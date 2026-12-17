// `plautus check`: load each page in a real browser, settle it,
// and run the design rules, reporting every finding at once
// instead of failing at the first. Statius loads lazily here,
// so importing the package, or asking for help, needs none of
// it; without it the error names the install step.

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { Args } from "./args.ts";
import {
  baselinePaths,
  settleBaseline,
  shownPath,
  writeFileAtomic,
} from "./baseline.ts";
import { PlautusError } from "./errors.ts";
import { type Outcome, SCHEMA_VERSION } from "./format.ts";
import type { ResolvedConfig, RuleEntry } from "./load-config.ts";
import {
  type CheckVerdict,
  checkVerdict,
  CLEAN_RULE,
  findingCounts,
  findingsPass,
  renderExperiencePage,
  significant,
} from "./report.ts";
import { isRuleJob, readLayoutShift } from "./rules-page.ts";
import { audit, type RuleFinding, type RuleName, RULES } from "./rules.ts";
import { settlePage, trackRequests, urlPattern } from "./settle.ts";
import { didYouMean } from "./suggest.ts";
import {
  type SweepAxis,
  type SweepPage,
  toVariant,
  withParams,
} from "./sweep.ts";
import {
  closingLine,
  failLine,
  type Paint,
  plural,
  SEPARATOR,
  truncateWords,
} from "./terminal.ts";
import {
  CLEAN_PRINCIPLE,
  EVENT_LABEL,
  firstLine,
  matchesIgnore,
  type ResponseListener,
  shortUrl,
  statusLine,
  type Watch,
  watch,
  watchOrigins,
  type WatchPage,
} from "./watch.ts";

export interface CheckPrinciple {
  readonly name: string;
  readonly principle: string;
  readonly source: string;
  readonly why: string;
}

/** One finding, as JSON and both text formats print it. */
export interface CheckFinding {
  readonly rule: string;
  readonly kind: string;
  readonly path: string;
  readonly message: string;
  readonly principle: CheckPrinciple;
  readonly url: string;
  readonly variant: string;
}

// Rules that force hover or focus through DevTools, which only
// Chromium has; on another browser check stops before it launches.
const DEVTOOLS_RULES: ReadonlySet<RuleName> = new Set(["states", "touch"]);

const DEFAULT_RULES: readonly RuleName[] = [
  "overflow",
  "borders",
  "fits",
  "ring",
  "clickable",
  "target",
  "readable",
  "contrast",
  "scroll",
  "images",
  "motion",
];

function principleOf(rule: RuleName): CheckPrinciple {
  const entry = RULES[rule];
  return {
    name: entry.name,
    principle: entry.principle,
    source: entry.source,
    why: entry.why,
  };
}

function isRuleName(value: string): value is RuleName {
  return Object.hasOwn(RULES, value);
}

function usage(message: string): PlautusError {
  return new PlautusError("PL_USAGE", `plautus check: ${message}`);
}

// Read as `sweep` reads a variant, so a token names and checks the
// same variant in a test and here.
function variantFor(value: string): Variant {
  try {
    return {
      ...toVariant(value),
      failGlobs: value
        .split(/\s+/)
        .filter((token) => token.startsWith("fail="))
        .map((token) => token.slice("fail=".length)),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw usage(`--sweep: ${reason.replace(/^plautus: /, "")}`);
  }
}

function effectiveRules(
  args: Args,
  config: ResolvedConfig,
): readonly RuleEntry[] {
  const entries: RuleEntry[] = [...(config.rules ?? [])];
  for (const name of args.rules) {
    if (!isRuleName(name)) {
      throw usage(
        `--rule takes a rule name, not ${JSON.stringify(name)}${didYouMean(name, Object.keys(RULES))}`,
      );
    }
    // The dialog opens from a trigger only the config can name.
    if (name === "dialog")
      throw usage(
        '--rule dialog needs the trigger that opens it: add { rule: "dialog", selector } to the config\'s rules',
      );
    const present = entries.some(
      (entry) => entry.rule === name && entry.selector === undefined,
    );
    if (!present) entries.push({ rule: name });
  }
  if (entries.length === 0) {
    return DEFAULT_RULES.map((rule) => ({ rule }));
  }
  return entries;
}

function pageUrls(args: Args, config: ResolvedConfig): readonly string[] {
  if (args.positionals.length > 0) return args.positionals;
  if (config.urls !== undefined && config.urls.length > 0) return config.urls;
  if (config.url !== undefined) return [config.url];
  const where = config.file ?? "plautus.config.ts";
  throw usage(`no URL: pass one or more, or set url or urls in ${where}`);
}

// Each page once per case, its params set on the URL, so a finding
// and a baseline entry name the case by the URL they carry.
function effectiveUrls(args: Args, config: ResolvedConfig): readonly string[] {
  const urls = pageUrls(args, config);
  const cases = config.cases;
  if (cases === undefined) return urls;
  return urls.flatMap((url) =>
    cases.map((visit) => withParams(url, visit.params)),
  );
}

interface Variant {
  readonly name: string;
  readonly axes: readonly SweepAxis[];
  // Kept from the token, since `--clean` asks whether a `fail=` route
  // answered the page's own document.
  readonly failGlobs: readonly string[];
}

function effectiveVariants(
  args: Args,
  config: ResolvedConfig,
): readonly Variant[] {
  const tokens = args.sweeps.length > 0 ? args.sweeps : (config.sweeps ?? []);
  const base: Variant = { name: "default", axes: [], failGlobs: [] };
  if (tokens.length === 0) return [base];
  return [base, ...tokens.map(variantFor)];
}

/** A sweep page that can open the URL it checks, and be watched. */
type CheckPage = SweepPage &
  WatchPage & {
    goto(url: string): Promise<unknown>;
    url(): string;
    addInitScript(script: string): Promise<void>;
    close(): Promise<void>;
  };

/** One page and variant's layout shift on mount. */
interface ClsScore {
  readonly url: string;
  readonly variant: string;
  readonly score: number;
}

/** What `--clean` leaves out, as `watch` takes it. */
interface CleanRun {
  readonly ignore: readonly (string | RegExp)[];
}

/** One navigation's answer, as `--clean` reads the page's document. */
interface DocumentResponse {
  readonly url: string;
  readonly status: number;
  readonly statusText: string;
}

/** What `--clean` watches on one page, from before it opens. */
interface Watched {
  readonly run: Watch;
  readonly ignore: readonly (string | RegExp)[];
  // Every navigation's answer, in order: `watch` leaves the document
  // to a test's `goto`, and statius's `goto` returns no response, so
  // check reads it here, or a page that answers 404 would pass.
  readonly documents: DocumentResponse[];
  stop(): void;
}

function watchDocuments(
  page: CheckPage,
  run: Watch,
  ignore: readonly (string | RegExp)[],
): Watched {
  const documents: DocumentResponse[] = [];
  const onResponse: ResponseListener = (response) => {
    if (!response.request().isNavigationRequest()) return;
    documents.push({
      url: response.url(),
      status: response.status(),
      statusText: response.statusText(),
    });
  };
  page.on("response", onResponse);
  return {
    run,
    ignore,
    documents,
    stop(): void {
      run.stop();
      page.off("response", onResponse);
    },
  };
}

const withoutHash = (url: string): string => url.split("#", 1)[0] ?? url;

// The document the page shows: the last navigation answered at its
// URL, so a redirect chain counts by where it ended, and a frame's
// navigation, which Chromium also marks as one, doesn't count. A
// `fail=` route that matched it broke it on purpose, as it breaks
// a subresource.
function documentFinding(
  page: CheckPage,
  watched: Watched,
  from: number,
  url: string,
  variant: Variant,
): CheckFinding | undefined {
  const shown = withoutHash(page.url());
  const document = watched.documents
    .slice(from)
    .findLast((response) => withoutHash(response.url) === shown);
  if (document === undefined || document.status < 400) return undefined;
  const message = statusLine(document.status, document.statusText);
  if (matchesIgnore(watched.ignore, message, document.url)) return undefined;
  if (variant.failGlobs.some((glob) => urlPattern(glob).test(document.url)))
    return undefined;
  return {
    rule: CLEAN_RULE,
    kind: EVENT_LABEL.status,
    path: shortUrl(document.url, watchOrigins(watched.run)),
    message,
    principle: CLEAN_PRINCIPLE,
    url,
    variant: variant.name,
  };
}

// Wide enough for a stack's first line, short enough that a minified
// bundle's one-line error doesn't fill the screen.
const PROBLEM_WIDTH = 200;

// Each problem `run` recorded from `from` on, as a finding keyed by
// what holds from run to run: its kind, where it came from without a
// line, and its text's first line. A sweep that breaks requests on
// purpose (`fail=`, `offline`) checks how the page copes, so the
// requests it broke aren't the page's fault; the default variant
// reports the page's own.
function cleanFindings(
  run: Watch,
  from: number,
  url: string,
  variant: Variant,
): CheckFinding[] {
  const breaksRequests = variant.axes.some(
    (axis) => axis.axis === "network" && axis.name !== "slow",
  );
  const origins = watchOrigins(run);
  return run.events
    .slice(from)
    .filter(
      (event) =>
        !breaksRequests || (event.kind !== "status" && event.kind !== "failed"),
    )
    .map((event) => ({
      rule: CLEAN_RULE,
      kind: EVENT_LABEL[event.kind],
      path: event.url === null ? "page" : shortUrl(event.url, origins),
      message: truncateWords(firstLine(event.text), PROBLEM_WIDTH),
      principle: CLEAN_PRINCIPLE,
      url,
      variant: variant.name,
    }));
}

/** What one page and variant yielded: its findings and mount shift. */
interface Collected {
  readonly findings: CheckFinding[];
  readonly cls: ClsScore | undefined;
}

/** What the whole run yielded: findings, and each measured mount shift. */
interface CollectedAll {
  readonly findings: CheckFinding[];
  readonly cls: readonly ClsScore[];
}

async function collectVariant(
  page: CheckPage,
  url: string,
  variant: Variant,
  entries: readonly RuleEntry[],
  axe: boolean,
  clsBudget: number | undefined,
  watched: Watched | undefined,
): Promise<Collected> {
  const findings: CheckFinding[] = [];
  const start = { viewport: page.viewportSize() };
  const before = variant.axes.filter((axis) => axis.when !== "after-open");
  const after = variant.axes.filter((axis) => axis.when === "after-open");
  try {
    // `--clean` holds a variant to its own load, or for one set after
    // the page opens to what follows its setting, since the load
    // before it is the default variant's and is reported there.
    // Its document is read only when it loaded one.
    let from = 0;
    let documentsFrom: number | undefined = 0;
    for (const axis of before) await axis.apply(page, start);
    if (before.length > 0) {
      from = watched?.run.events.length ?? 0;
      documentsFrom = watched?.documents.length ?? 0;
      await page.goto(url);
    } else if (watched !== undefined && after.length > 0) {
      await settlePage(page);
      from = watched.run.events.length;
      documentsFrom = undefined;
    }
    for (const axis of after) await axis.apply(page, start);
    await settlePage(page);
    // Stopped here, before the rules' probes hover, press and click,
    // so a problem names the load and not a probe.
    if (watched !== undefined) {
      const document =
        documentsFrom === undefined
          ? undefined
          : documentFinding(page, watched, documentsFrom, url, variant);
      if (document !== undefined) findings.push(document);
      findings.push(...cleanFindings(watched.run, from, url, variant));
      watched.stop();
    }
    // Read the mount shift now, as the `shift` rule scores it,
    // because rule probes after this point move things it could
    // count. A sweep applied after the page opens (rtl, pseudo, text
    // spacing, text zoom, container) shares the default's mount and
    // shifts the page itself, so neither the budget nor the rule
    // measures it.
    let cls: ClsScore | undefined;
    if (clsBudget !== undefined && after.length === 0) {
      const score = await readLayoutShift(page).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new PlautusError(
          "PL_UNSUPPORTED",
          `plautus check: --cls can't measure ${url}: ${message.replace(/^plautus: /, "")}`,
          { cause: error },
        );
      });
      cls = { url, variant: variant.name, score };
    }
    // One measurement per scope: entries sharing a selector run
    // as a batch, so a default check walks the page once. `shift`
    // leads, so the page's group runs first.
    const groups = new Map<string | undefined, RuleEntry[]>();
    const ordered = entries
      .filter((entry) => entry.rule !== "shift" || after.length === 0)
      .toSorted(
        (a, b) => Number(b.rule === "shift") - Number(a.rule === "shift"),
      );
    for (const entry of ordered) {
      const group = groups.get(entry.selector) ?? [];
      group.push(entry);
      groups.set(entry.selector, group);
    }
    for (const [selector, group] of groups) {
      const scope = selector === undefined ? page : page.locator(selector);
      const jobs = group.map((entry) => {
        const { rule, selector: _s, tokensFile: _t, ...options } = entry;
        const job = { rule, options };
        // invariant: the config's loader checked each key against its
        // rule, and `--rule` adds none.
        if (!isRuleJob(job)) throw new Error(`plautus: ${rule}: bad options`);
        return job;
      });
      let found: RuleFinding[];
      try {
        found = await audit(scope, jobs);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const rules = jobs.map((job) => job.rule).join(", ");
        throw new PlautusError(
          "PL_INPUT",
          `plautus check: ${rules} couldn't measure ${url}: ${message}`,
          { cause: error },
        );
      }
      for (const finding of found) {
        findings.push({
          rule: finding.rule,
          kind: finding.kind,
          path: finding.path,
          message: finding.message,
          principle: principleOf(finding.rule),
          url,
          variant: variant.name,
        });
      }
    }
    if (axe) {
      const found = await audit(page, "axe").catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new PlautusError(
          "PL_UNSUPPORTED",
          `plautus check: the axe sweep couldn't run: ${message.replace(/^plautus: /, "")}`,
          { cause: error },
        );
      });
      for (const finding of found) {
        findings.push({
          ...finding,
          principle: principleOf("axe"),
          url,
          variant: variant.name,
        });
      }
    }
    return { findings, cls };
  } finally {
    for (const axis of [...after].reverse()) await axis.reset(page, start);
    for (const axis of [...before].reverse()) await axis.reset(page, start);
  }
}

/** Inputs a run resolved that its output names back. */
interface RunInputs {
  readonly clean: boolean;
  readonly preset: string | undefined;
  readonly urlsFile: string | undefined;
  readonly report: string | undefined;
}

const inputNotes = (inputs: RunInputs): string[] => [
  ...(inputs.clean ? ["clean run"] : []),
  ...(inputs.preset === undefined ? [] : [`preset ${inputs.preset}`]),
  ...(inputs.urlsFile === undefined ? [] : [`pages from ${inputs.urlsFile}`]),
];

function humanText(
  paint: Paint,
  judged: CheckVerdict,
  inputs: RunInputs,
  findings: readonly CheckFinding[],
  urls: readonly string[],
  entries: readonly RuleEntry[],
  browserName: string,
  elapsedS: string,
  baseline?: BaselineOutcome,
  budget?: BudgetOutcome,
  clsOutcome?: ClsOutcome,
): string {
  const pageWord = urls.length === 1 ? "page" : "pages";
  const detail = `${urls.length} ${pageWord}${SEPARATOR}${plural(entries.length, "rule")}${SEPARATOR}checked in ${elapsedS}`;
  const verdict = judged.ok
    ? closingLine(
        paint,
        judged.word,
        [...judged.reasons, detail].join(SEPARATOR),
      )
    : failLine(paint, judged.word, judged.reasons.join(SEPARATOR));
  const lines = [
    verdict,
    `  ${paint.dim([`checked ${urls.join(" ")}`, browserName, ...inputNotes(inputs)].join(SEPARATOR))}`,
  ];
  if (findings.length > 0) {
    lines.push("");
    let rule: string | undefined;
    for (const finding of findings) {
      if (finding.rule !== rule) {
        rule = finding.rule;
        const head =
          finding.variant === "default" ? "" : ` · ${finding.variant}`;
        lines.push(
          `  ${paint.bold(finding.rule)}${paint.dim(`${head}${SEPARATOR}${finding.principle.name} (${finding.principle.principle})`)}`,
        );
      }
      // A rule's message already leads with its path; an axe one doesn't.
      lines.push(
        finding.rule === CLEAN_RULE
          ? cleanRow(paint, finding)
          : `    ${finding.message.startsWith(finding.path) ? finding.message : `${finding.path}: ${finding.message}`}`,
      );
    }
    if (!findingsPass({ findings, budget, baseline }))
      lines.push(
        "",
        failLine(paint, findingCounts(findings).join(", "), "fix and rerun"),
        ...cleanHints(findings).map((line) => `  ${paint.dim(line)}`),
      );
  }
  if (baseline !== undefined) lines.push(`  ${paint.dim(baseline.note)}`);
  if (budget !== undefined) lines.push(`  ${paint.dim(budgetLine(budget))}`);
  if (clsOutcome !== undefined)
    for (const line of clsLines(clsOutcome)) lines.push(`  ${paint.dim(line)}`);
  if (inputs.report !== undefined)
    lines.push(`  ${paint.dim(`report written to ${inputs.report}`)}`);
  return lines.join("\n");
}

// As `toBeClean` prints a problem: its kind, its text, then where it
// came from, which a console message doesn't say.
const KIND_WIDTH = Math.max(
  ...Object.values(EVENT_LABEL).map((label) => label.length),
);

const cleanRow = (paint: Paint, finding: CheckFinding): string =>
  `    ${finding.kind.padEnd(KIND_WIDTH)}  ${finding.message}${finding.path === "page" ? "" : paint.dim(`${SEPARATOR}${finding.path}`)}`;

// The first problem as an ignore entry, so the footer shows the
// config that would let it through: a request's path, which its URL
// holds, else the first words of what the page said.
function cleanHints(findings: readonly CheckFinding[]): string[] {
  const first = findings.find((finding) => finding.rule === CLEAN_RULE);
  if (first === undefined) return [];
  const request = first.kind === "status" || first.kind === "failed";
  const example = request
    ? (first.path.split("?", 1)[0] ?? first.path)
    : truncateWords(first.message, 32).replace(/…$/, "");
  return [
    `to ignore one, set the config's clean: { ignore: [${JSON.stringify(example)}] }`,
    CLEAN_PRINCIPLE.why,
  ];
}

const budgetLine = (budget: BudgetOutcome): string =>
  `budget: ${budget.findings} of ${budget.limit} findings${budget.over > 0 ? `, over by ${budget.over}` : ""}`;

const clsLines = (cls: ClsOutcome): string[] => [
  `layout shift on mount: worst ${significant(cls.worst)} of ${cls.budget}`,
  ...cls.over.map(
    (entry) =>
      `${significant(entry.score)} on ${entry.url}${entry.variant === "default" ? "" : ` · ${entry.variant}`}`,
  ),
];

// Verdict first, then what was checked and every limit, so an agent
// reads the same facts as the terminal and the JSON before the rows.
function agentText(
  judged: CheckVerdict,
  inputs: RunInputs,
  findings: readonly CheckFinding[],
  urls: readonly string[],
  entries: readonly RuleEntry[],
  variants: readonly string[],
  browserName: string,
  baseline?: BaselineOutcome,
  budget?: BudgetOutcome,
  clsOutcome?: ClsOutcome,
): string {
  const lines = [
    judged.reasons.length === 0
      ? judged.word
      : `${judged.word}: ${judged.reasons.join("; ")}`,
    [
      `checked ${urls.join(" ")} on ${browserName}`,
      `${entries.length} rules`,
      `variants ${variants.join(", ")}`,
      ...inputNotes(inputs),
    ].join("; "),
  ];
  if (inputs.report !== undefined)
    lines.push(`report written to ${inputs.report}`);
  if (baseline !== undefined) lines.push(baseline.note);
  if (budget !== undefined) lines.push(budgetLine(budget));
  if (clsOutcome !== undefined) lines.push(...clsLines(clsOutcome));
  if (!findingsPass({ findings, budget, baseline }))
    lines.push(...cleanHints(findings).slice(0, 1));
  for (const finding of findings)
    lines.push(
      `${finding.rule}\t${finding.kind}\t${finding.path}\t${finding.message}\t${finding.url}\t${finding.variant}`,
    );
  return lines.join("\n");
}

async function launchPage(
  browserName: "chromium" | "webkit",
  baseUrl: string | undefined,
  daemon: boolean,
): Promise<{
  readonly browser: {
    close(): Promise<void>;
  };
  readonly openPage: () => Promise<CheckPage>;
}> {
  const statius = await import("statius").catch((error: unknown) => {
    throw new PlautusError(
      "PL_UNSUPPORTED",
      "plautus check: needs statius to drive a browser: bun add -d statius, then bunx statius install chromium",
      { cause: error },
    );
  });
  if (statius.installedExecutable(browserName) === null) {
    throw new PlautusError(
      "PL_UNSUPPORTED",
      `plautus check: no ${browserName} installed: bunx statius install ${browserName}`,
    );
  }
  const browserType =
    browserName === "webkit" ? statius.webkit : statius.chromium;
  const lease = browserName === "chromium" && daemon ? { daemon: true } : {};
  const browser = await browserType.launch(lease).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    throw new PlautusError(
      "PL_UNSUPPORTED",
      `plautus check: ${browserName} didn't start: ${message}`,
      { cause: error },
    );
  });
  const openPage = async (): Promise<CheckPage> => {
    const context = await browser.newContext(
      baseUrl === undefined ? {} : { baseURL: baseUrl },
    );
    return context.newPage();
  };
  return { browser, openPage };
}

async function collectJob(
  openPage: () => Promise<CheckPage>,
  url: string,
  variant: Variant,
  entries: readonly RuleEntry[],
  axe: boolean,
  clsBudget: number | undefined,
  clean: CleanRun | undefined,
): Promise<Collected> {
  const page = await openPage();
  let watched: Watched | undefined;
  try {
    // Both watch the page from before it opens: `--clean` for what it
    // reports as it loads, `feedback` for the requests it sends, whose
    // tracker `watch` installs too.
    if (clean !== undefined)
      watched = watchDocuments(
        page,
        await watch(page, { ignore: clean.ignore }),
        clean.ignore,
      );
    else if (entries.some((entry) => entry.rule === "feedback"))
      await trackRequests(page);
    try {
      await page.goto(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new PlautusError(
        "PL_INPUT",
        `plautus check: couldn't open ${url}: ${message}`,
        { cause: error },
      );
    }
    return await collectVariant(
      page,
      url,
      variant,
      entries,
      axe,
      clsBudget,
      watched,
    );
  } finally {
    watched?.stop();
    await page.close().catch(() => undefined);
  }
}

const JOB_LANES = 4;

async function collectAll(
  openPage: () => Promise<CheckPage>,
  urls: readonly string[],
  variants: readonly Variant[],
  entries: readonly RuleEntry[],
  axe: boolean,
  clsBudget: number | undefined,
  clean: CleanRun | undefined,
): Promise<CollectedAll> {
  const jobs = urls.flatMap((url) =>
    variants.map((variant) => ({ url, variant })),
  );
  const perJob: Collected[] = jobs.map(() => ({
    findings: [],
    cls: undefined,
  }));
  const failures: Error[] = [];
  let next = 0;
  const work = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      const job = jobs[index];
      if (job === undefined) return;
      try {
        perJob[index] = await collectJob(
          openPage,
          job.url,
          job.variant,
          entries,
          axe,
          clsBudget,
          clean,
        );
      } catch (error) {
        failures[index] =
          error instanceof Error ? error : new Error(String(error));
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(JOB_LANES, jobs.length) }, work),
  );
  for (const failure of failures) {
    if (failure !== undefined) throw failure;
  }
  const findings: CheckFinding[] = [];
  const seen = new Set<string>();
  const cls: ClsScore[] = [];
  for (const found of perJob) {
    if (found.cls !== undefined) cls.push(found.cls);
    for (const finding of found.findings) {
      // A problem the page reports under every variant is the page's:
      // it is named once, under the first variant that hit it, the
      // default first, so a variant names only what its load added.
      const variant = finding.rule === CLEAN_RULE ? "" : finding.variant;
      const key = `${finding.url}\n${variant}\n${finding.rule}\n${finding.kind}\n${finding.path}\n${finding.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(finding);
    }
  }
  return { findings, cls };
}

/** One finding as a check baseline names it. */
interface BaselineEntry {
  readonly url: string;
  readonly variant: string;
  readonly rule: string;
  readonly kind: string;
  readonly path: string;
  readonly message: string;
}

interface BudgetOutcome {
  readonly limit: number;
  readonly findings: number;
  readonly over: number;
}

interface ClsOutcome {
  readonly budget: number;
  readonly worst: number;
  /** Each page and variant whose mount shifted past the budget. */
  readonly over: readonly ClsScore[];
}

interface BaselineOutcome {
  /** Findings to report: every finding, or only the new ones. */
  readonly findings: CheckFinding[];
  readonly ok: boolean;
  readonly name: string;
  readonly status: "held" | "written" | "updated" | "mismatch" | "missing";
  readonly fresh: number;
  readonly gone: number;
  readonly path: string;
  readonly note: string;
}

const entryOf = (finding: CheckFinding): BaselineEntry => ({
  url: finding.url,
  variant: finding.variant,
  rule: finding.rule,
  kind: finding.kind,
  path: finding.path,
  message: finding.message,
});

const entryKey = (entry: BaselineEntry): string =>
  [
    entry.url,
    entry.variant,
    entry.rule,
    entry.kind,
    entry.path,
    entry.message,
  ].join("\n");

function baselineBytes(entries: readonly BaselineEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => {
    const ka = entryKey(a);
    const kb = entryKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return new TextEncoder().encode(`${JSON.stringify(sorted, null, 2)}\n`);
}

function isEntry(value: unknown): value is BaselineEntry {
  if (typeof value !== "object" || value === null) return false;
  return ["url", "variant", "rule", "kind", "path", "message"].every(
    (name) => typeof Reflect.get(value, name) === "string",
  );
}

function readBaseline(path: string): BaselineEntry[] {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: BaselineEntry[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (!isEntry(item)) continue;
    const key = entryKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(item);
  }
  return entries;
}

function settleCheckBaseline(
  findings: readonly CheckFinding[],
  name: string,
  update: boolean,
  browserName: string,
  config: ResolvedConfig,
): BaselineOutcome {
  const anchorDir =
    config.file === undefined ? process.cwd() : dirname(resolve(config.file));
  const anchor = join(anchorDir, "check");
  const paths = baselinePaths(anchor, name, "sweep", browserName);
  const stored = readBaseline(paths.baseline);
  const storedByKey = new Map(stored.map((entry) => [entryKey(entry), entry]));
  const currentKeys = new Set(
    findings.map((finding) => entryKey(entryOf(finding))),
  );
  const fresh = findings.filter(
    (finding) => !storedByKey.has(entryKey(entryOf(finding))),
  );
  const gone = stored.filter((entry) => !currentKeys.has(entryKey(entry)));
  const merged = [
    ...stored.filter((entry) => currentKeys.has(entryKey(entry))),
    ...fresh.map(entryOf),
  ];
  const state = settleBaseline(name, "sweep", baselineBytes(merged), {
    testFile: anchor,
    variant: browserName,
    ...(update ? { update: true } : {}),
  });
  const shown = shownPath(state.path);
  if (state.status === "written") {
    const status = state.reason === "update" ? "updated" : "written";
    return {
      findings: [...findings],
      ok: true,
      name,
      status,
      fresh: 0,
      gone: 0,
      path: shown,
      note: `baseline ${name} ${status} (${shown})`,
    };
  }
  if (state.status === "missing") {
    return {
      findings: [],
      ok: false,
      name,
      status: "missing",
      fresh: findings.length,
      gone: 0,
      path: shown,
      note: `run check --baseline ${name} --update locally, then commit the baseline`,
    };
  }
  if (fresh.length === 0 && gone.length === 0)
    return {
      findings: [...findings],
      ok: true,
      name,
      status: "held",
      fresh: 0,
      gone: 0,
      path: shown,
      note: `baseline ${name} held (${shown})`,
    };
  writeFileAtomic(state.artifactPath, baselineBytes(findings.map(entryOf)));
  return {
    findings: fresh,
    ok: false,
    name,
    status: "mismatch",
    fresh: fresh.length,
    gone: gone.length,
    path: shown,
    note: `received at ${shownPath(state.artifactPath)}; run check --baseline ${name} --update to accept`,
  };
}

// Not exported from the package, because it takes the CLI's parsed
// arguments, which change with every flag check gains.
export async function runCheck(
  args: Args,
  config: ResolvedConfig,
): Promise<Outcome> {
  const started = performance.now();
  const urls = effectiveUrls(args, config);
  const entries = effectiveRules(args, config);
  const variants = effectiveVariants(args, config);
  const browserName = args.browser ?? config.browser ?? "chromium";
  const clsLimit = args.cls ?? config.cls;
  // The flag wins over the config, so `--clean=false` turns the
  // config's off; the ignore list is the config's either way, since
  // no flag sets one.
  const cleanConfig = config.clean;
  const clean: CleanRun | undefined =
    (args.clean ?? (cleanConfig !== undefined && cleanConfig !== false))
      ? {
          ignore:
            typeof cleanConfig === "object" ? (cleanConfig.ignore ?? []) : [],
        }
      : undefined;
  const shiftRule = entries.some((entry) => entry.rule === "shift");
  if (browserName !== "chromium" && (clsLimit !== undefined || shiftRule))
    throw new PlautusError(
      "PL_UNSUPPORTED",
      `plautus check: ${browserName} doesn't report layout shift, so ${clsLimit === undefined ? "the shift rule" : "--cls"} can't measure it: run it on chromium`,
    );
  if (browserName !== "chromium") {
    const needs = entries.filter((entry) => DEVTOOLS_RULES.has(entry.rule));
    if (needs.length > 0)
      throw new PlautusError(
        "PL_UNSUPPORTED",
        `plautus check: ${[...new Set(needs.map((entry) => entry.rule))].join(", ")} forces states through DevTools, which ${browserName} lacks: run it on chromium`,
      );
    // The coarse axis turns on touch through DevTools too, so it stops
    // here rather than after a launch.
    const touch = variants.filter((variant) =>
      variant.axes.some((axis) => axis.axis === "pointer"),
    );
    if (touch.length > 0)
      throw new PlautusError(
        "PL_UNSUPPORTED",
        `plautus check: the ${touch.map((variant) => variant.name).join(", ")} sweep turns on touch through DevTools, which ${browserName} lacks: run it on chromium`,
      );
  }

  const { browser, openPage } = await launchPage(
    browserName,
    config.baseUrl,
    args.daemon,
  );

  let findings: CheckFinding[];
  let clsScores: readonly ClsScore[];
  try {
    const collected = await collectAll(
      openPage,
      urls,
      variants,
      entries,
      args.axe,
      clsLimit,
      clean,
    );
    findings = collected.findings;
    clsScores = collected.cls;
  } finally {
    await browser.close();
  }

  const baselineName = args.baseline ?? config.baseline;
  const settled =
    baselineName === undefined
      ? undefined
      : settleCheckBaseline(
          findings,
          baselineName,
          args.updateBaseline,
          browserName,
          config,
        );
  if (settled !== undefined) findings = settled.findings;

  const budgetLimit = args.budget ?? config.budget;
  const budget: BudgetOutcome | undefined =
    budgetLimit === undefined
      ? undefined
      : {
          limit: budgetLimit,
          findings: findings.length,
          over: Math.max(0, findings.length - budgetLimit),
        };
  const clsOutcome: ClsOutcome | undefined =
    clsLimit === undefined
      ? undefined
      : {
          budget: clsLimit,
          worst: Math.max(0, ...clsScores.map((entry) => entry.score)),
          over: clsScores.filter((entry) => entry.score > clsLimit),
        };

  const byRule: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  for (const finding of findings) {
    byRule[finding.rule] = (byRule[finding.rule] ?? 0) + 1;
    byKind[finding.kind] = (byKind[finding.kind] ?? 0) + 1;
  }
  const elapsedS = `${((performance.now() - started) / 1000).toPrecision(3)} s`;
  // The shift budget stands apart from findings, so neither a
  // baseline nor a findings budget can let a shift through.
  const ok =
    (clsOutcome === undefined || clsOutcome.over.length === 0) &&
    (settled === undefined || settled.ok) &&
    (budget === undefined
      ? settled !== undefined || findings.length === 0
      : budget.over === 0);
  const baselineSummary =
    settled === undefined
      ? undefined
      : {
          name: settled.name,
          status: settled.status,
          path: settled.path,
          fresh: settled.fresh,
          gone: settled.gone,
        };
  const judged = checkVerdict({
    ok,
    findings,
    budget,
    cls: clsOutcome,
    baseline: baselineSummary,
  });
  const reportPath = args.report ?? config.report;
  // The urls file is the pages' source only when no URL was passed.
  const inputs: RunInputs = {
    clean: clean !== undefined,
    preset: args.preset,
    urlsFile: args.positionals.length > 0 ? undefined : config.urlsFile,
    report: reportPath,
  };
  if (reportPath !== undefined) {
    const page = renderExperiencePage({
      ok,
      urls,
      rules: entries.length,
      variants: variants.map((variant) => variant.name),
      browser: browserName,
      preset: inputs.preset,
      urlsFile: inputs.urlsFile,
      clean: inputs.clean,
      findings,
      budget,
      cls: clsOutcome,
      baseline: baselineSummary,
      elapsedMs: performance.now() - started,
    });
    try {
      mkdirSync(dirname(resolve(reportPath)), { recursive: true });
      await Bun.write(reportPath, page);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new PlautusError(
        "PL_INPUT",
        `plautus check: couldn't write the report at ${reportPath}: ${message}`,
        { cause: error },
      );
    }
  }
  return {
    exitCode: ok ? 0 : 1,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok,
      command: "check",
      summary: {
        verdict: { word: judged.word, reasons: judged.reasons },
        pages: urls.length,
        urls: [...urls],
        findings: findings.length,
        rules: entries.length,
        variants: variants.map((variant) => variant.name),
        browser: browserName,
        ...(inputs.clean ? { clean: true } : {}),
        ...(inputs.preset === undefined ? {} : { preset: inputs.preset }),
        ...(inputs.urlsFile === undefined ? {} : { urlsFile: inputs.urlsFile }),
        ...(inputs.report === undefined ? {} : { report: inputs.report }),
        byRule,
        byKind,
        ...(baselineSummary === undefined ? {} : { baseline: baselineSummary }),
        ...(budget === undefined ? {} : { budget }),
        ...(clsOutcome === undefined ? {} : { cls: clsOutcome }),
      },
      findings,
    },
    text: (format, paint) =>
      format === "human"
        ? humanText(
            paint,
            judged,
            inputs,
            findings,
            urls,
            entries,
            browserName,
            elapsedS,
            settled,
            budget,
            clsOutcome,
          )
        : agentText(
            judged,
            inputs,
            findings,
            urls,
            entries,
            variants.map((variant) => variant.name),
            browserName,
            settled,
            budget,
            clsOutcome,
          ),
  };
}
