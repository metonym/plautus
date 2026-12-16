// `plautus check`: load each page in a real browser, settle it,
// and run the design rules, reporting every finding at once
// instead of failing at the first. Statius loads lazily here,
// so importing the package, or asking for help, needs none of
// it; without it the error names the install step.

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { runAxeSweep } from "./a11y.ts";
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
  findingsPass,
  renderExperiencePage,
  significant,
} from "./report.ts";
import { isRuleJob } from "./rules-page.ts";
import {
  findRuleProblemsMany,
  type RuleFinding,
  type RuleName,
  RULES,
} from "./rules.ts";
import { settlePage } from "./settle.ts";
import { didYouMean } from "./suggest.ts";
import {
  type SweepAxis,
  sweepColorScheme,
  sweepDir,
  sweepForcedColors,
  type SweepPage,
  sweepPseudoLocale,
  sweepReducedMotion,
  sweepTextSpacing,
  sweepTextZoom,
  sweepWidth,
} from "./sweep.ts";
import {
  closingLine,
  failLine,
  type Paint,
  plural,
  SEPARATOR,
} from "./terminal.ts";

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
  "scroll",
  "images",
  "motion",
];

const AXE_PRINCIPLE: CheckPrinciple = {
  name: "Accessible to everyone",
  principle: "WCAG 2",
  source: "axe-core, through statius",
  why: "a page a person can't operate excludes them",
};

/** The mount-shift score the observer below accumulates on `window`. */
declare global {
  interface Window {
    __plautusCls?: number;
    __plautusClsSupported?: boolean;
  }
}

// Installed before the first navigation, so shifts during mount
// count instead of only those after load; it reruns on every
// navigation, so a variant reload measures its own mount. A
// browser without layout-shift reporting leaves the supported
// flag false, which check names instead of passing silently.
// observe() ignores an entry type it doesn't know rather than
// throwing, so support is read from supportedEntryTypes.
const CLS_INIT_SCRIPT = `
window.__plautusCls = 0;
window.__plautusClsSupported =
  typeof PerformanceObserver === "function" &&
  Array.isArray(PerformanceObserver.supportedEntryTypes) &&
  PerformanceObserver.supportedEntryTypes.includes("layout-shift");
if (window.__plautusClsSupported) {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (!entry.hadRecentInput) window.__plautusCls += entry.value;
    }
  }).observe({ type: "layout-shift", buffered: true });
}
`;

function principleOf(rule: RuleName): CheckPrinciple {
  const entry = RULES[rule];
  return {
    name: entry.name,
    principle: entry.principle,
    source: entry.source,
    why: entry.why,
  };
}

const SWEEP_TOKENS = [
  "pseudo",
  "zoom",
  "spacing",
  "forced",
  "dark",
  "light",
  "rtl",
  "ltr",
  "calm",
] as const;

function isRuleName(value: string): value is RuleName {
  return Object.hasOwn(RULES, value);
}

function usage(message: string): PlautusError {
  return new PlautusError("PL_USAGE", `plautus check: ${message}`);
}

function axisFor(token: string): SweepAxis {
  if (/^\d+$/.test(token)) return sweepWidth(Number(token));
  switch (token) {
    case "pseudo":
      return sweepPseudoLocale();
    case "zoom":
      return sweepTextZoom(2);
    case "spacing":
      return sweepTextSpacing();
    case "forced":
      return sweepForcedColors();
    case "dark":
      return sweepColorScheme("dark");
    case "light":
      return sweepColorScheme("light");
    case "rtl":
      return sweepDir("rtl");
    case "ltr":
      return sweepDir("ltr");
    case "calm":
      return sweepReducedMotion();
    default:
      throw usage(
        `--sweep takes a width in px or one of ${SWEEP_TOKENS.join(", ")}, not ${JSON.stringify(token)}${didYouMean(token, [...SWEEP_TOKENS])}`,
      );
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

function effectiveUrls(args: Args, config: ResolvedConfig): readonly string[] {
  if (args.positionals.length > 0) return args.positionals;
  if (config.urls !== undefined && config.urls.length > 0) return config.urls;
  if (config.url !== undefined) return [config.url];
  const where = config.file ?? "plautus.config.ts";
  throw usage(`no URL: pass one or more, or set url or urls in ${where}`);
}

interface Variant {
  readonly name: string;
  readonly axes: readonly SweepAxis[];
}

function effectiveVariants(
  args: Args,
  config: ResolvedConfig,
): readonly Variant[] {
  const tokens = args.sweeps.length > 0 ? args.sweeps : (config.sweeps ?? []);
  const base: Variant = { name: "default", axes: [] };
  if (tokens.length === 0) return [base];
  return [
    base,
    ...tokens.map((token) => {
      const axis = axisFor(token);
      return { name: axis.name, axes: [axis] };
    }),
  ];
}

/** A sweep page that can open the URL it checks. */
interface CheckPage extends SweepPage {
  goto(url: string): Promise<unknown>;
  close(): Promise<void>;
  addInitScript(source: string): Promise<void>;
}

/** One page and variant's layout shift on mount. */
interface ClsScore {
  readonly url: string;
  readonly variant: string;
  readonly score: number;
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
): Promise<Collected> {
  const findings: CheckFinding[] = [];
  const start = { viewport: page.viewportSize() };
  const before = variant.axes.filter((axis) => axis.when !== "after-open");
  const after = variant.axes.filter((axis) => axis.when === "after-open");
  try {
    for (const axis of before) await axis.apply(page, start);
    if (before.length > 0) await page.goto(url);
    for (const axis of after) await axis.apply(page, start);
    await settlePage(page);
    // Read the mount shift now, because rule probes after this
    // point move things the observer could count as shifts. A
    // sweep applied after the page opens (rtl, pseudo, text
    // spacing, text zoom, container) shares the default's mount
    // and shifts the page itself, so it isn't measured.
    let cls: ClsScore | undefined;
    if (clsBudget !== undefined && after.length === 0) {
      const read = await page.evaluate(
        () => ({
          score: window.__plautusCls ?? 0,
          supported: window.__plautusClsSupported === true,
        }),
        undefined,
      );
      if (!read.supported)
        throw new PlautusError(
          "PL_UNSUPPORTED",
          "plautus check: this browser doesn't report layout shift, so --cls can't measure it: run it on chromium",
        );
      cls = { url, variant: variant.name, score: read.score };
    }
    // One measurement per scope: entries sharing a selector run
    // as a batch, so a default check walks the page once.
    const groups = new Map<string | undefined, RuleEntry[]>();
    for (const entry of entries) {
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
        found = await findRuleProblemsMany(scope, jobs);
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
      const report = await runAxeSweep(page).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        throw new PlautusError(
          "PL_UNSUPPORTED",
          `plautus check: the axe sweep couldn't run: ${message}`,
          { cause: error },
        );
      });
      for (const violation of report.violations) {
        const target = violation.nodes[0]?.target.join(" ") ?? "page";
        findings.push({
          rule: "axe",
          kind: violation.id,
          path: target,
          message: `${violation.help} (${violation.impact ?? "no impact rated"}, ${violation.nodes.length} ${violation.nodes.length === 1 ? "node" : "nodes"})`,
          principle: AXE_PRINCIPLE,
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
  readonly preset: string | undefined;
  readonly urlsFile: string | undefined;
  readonly report: string | undefined;
}

const inputNotes = (inputs: RunInputs): string[] => [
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
        `    ${finding.message.startsWith(finding.path) ? finding.message : `${finding.path}: ${finding.message}`}`,
      );
    }
    if (!findingsPass({ findings, budget, baseline }))
      lines.push(
        "",
        failLine(paint, plural(findings.length, "finding"), "fix and rerun"),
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
): Promise<Collected> {
  const page = await openPage();
  try {
    if (clsBudget !== undefined) {
      try {
        await page.addInitScript(CLS_INIT_SCRIPT);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new PlautusError(
          "PL_UNSUPPORTED",
          `plautus check: couldn't install the layout-shift observer: ${message}`,
          { cause: error },
        );
      }
    }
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
    return await collectVariant(page, url, variant, entries, axe, clsBudget);
  } finally {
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
      const key = `${finding.url}\n${finding.variant}\n${finding.rule}\n${finding.kind}\n${finding.path}\n${finding.message}`;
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
  if (browserName !== "chromium" && clsLimit !== undefined)
    throw new PlautusError(
      "PL_UNSUPPORTED",
      `plautus check: ${browserName} doesn't report layout shift, so --cls can't measure it: run it on chromium`,
    );
  if (browserName !== "chromium") {
    const needs = entries.filter((entry) => DEVTOOLS_RULES.has(entry.rule));
    if (needs.length > 0)
      throw new PlautusError(
        "PL_UNSUPPORTED",
        `plautus check: ${[...new Set(needs.map((entry) => entry.rule))].join(", ")} forces states through DevTools, which ${browserName} lacks: run it on chromium`,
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
