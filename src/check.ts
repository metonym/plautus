// `plautus check`: load each page in a real browser, settle it,
// and run the design rules, reporting every finding at once
// instead of failing at the first. Statius loads lazily here,
// so importing the package, or asking for help, needs none of
// it; without it the error names the install step.

import { runAxeSweep } from "./a11y.ts";
import type { Args } from "./args.ts";
import type { RuleConfig } from "./config.ts";
import { PlautusError } from "./errors.ts";
import { type Outcome, SCHEMA_VERSION } from "./format.ts";
import type { ResolvedConfig } from "./load-config.ts";
import {
  findRuleProblemsMany,
  RULE_PRINCIPLES,
  type RuleFinding,
  type RuleName,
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
  sweepTextSpacing,
  sweepTextZoom,
  sweepWidth,
} from "./sweep.ts";
import { closingLine, failLine, type Paint, SEPARATOR } from "./terminal.ts";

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

const DEFAULT_RULES: readonly RuleName[] = [
  "overflow",
  "borders",
  "fits",
  "ring",
  "occluded",
  "target",
  "readable",
  "scroll",
  "images",
];

const AXE_PRINCIPLE: CheckPrinciple = {
  name: "Accessible to everyone",
  principle: "WCAG 2",
  source: "axe-core, through statius",
  why: "a page a person can't operate excludes them",
};

function principleOf(rule: RuleName): CheckPrinciple {
  const entry = RULE_PRINCIPLES[rule];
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
] as const;

function isRuleName(value: string): value is RuleName {
  return Object.hasOwn(RULE_PRINCIPLES, value);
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
    default:
      throw usage(
        `--sweep takes a width in px or one of ${SWEEP_TOKENS.join(", ")}, not ${JSON.stringify(token)}${didYouMean(token, [...SWEEP_TOKENS])}`,
      );
  }
}

function effectiveRules(
  args: Args,
  config: ResolvedConfig,
): readonly RuleConfig[] {
  const entries: RuleConfig[] = [...(config.rules ?? [])];
  for (const name of args.rules) {
    if (!isRuleName(name)) {
      throw usage(
        `--rule takes a rule name, not ${JSON.stringify(name)}${didYouMean(name, Object.keys(RULE_PRINCIPLES))}`,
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
}

async function collectVariant(
  page: CheckPage,
  url: string,
  variant: Variant,
  entries: readonly RuleConfig[],
  axe: boolean,
): Promise<CheckFinding[]> {
  const findings: CheckFinding[] = [];
  const start = { viewport: page.viewportSize() };
  const before = variant.axes.filter((axis) => axis.when !== "after-open");
  const after = variant.axes.filter((axis) => axis.when === "after-open");
  try {
    for (const axis of before) await axis.apply(page, start);
    if (before.length > 0) await page.goto(url);
    for (const axis of after) await axis.apply(page, start);
    await settlePage(page);
    // One measurement per scope: entries sharing a selector run
    // as a batch, so a default check walks the page once.
    const groups = new Map<string | undefined, RuleConfig[]>();
    for (const entry of entries) {
      const group = groups.get(entry.selector) ?? [];
      group.push(entry);
      groups.set(entry.selector, group);
    }
    for (const [selector, group] of groups) {
      const scope = selector === undefined ? page : page.locator(selector);
      const jobs = group.map((entry) => {
        const { rule, selector: _selector, ...options } = entry;
        return { rule, options };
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
    return findings;
  } finally {
    for (const axis of [...after].reverse()) await axis.reset(page, start);
    for (const axis of [...before].reverse()) await axis.reset(page, start);
  }
}

function humanText(
  paint: Paint,
  findings: readonly CheckFinding[],
  urls: readonly string[],
  entries: readonly RuleConfig[],
  browserName: string,
  elapsedS: string,
): string {
  const pageWord = urls.length === 1 ? "page" : "pages";
  const verdict =
    findings.length === 0
      ? closingLine(
          paint,
          "Clean",
          `${urls.length} ${pageWord}${SEPARATOR}${entries.length} rules${SEPARATOR}checked in ${elapsedS}`,
        )
      : `${paint.bad("✗")} ${findings.length} findings in ${urls.length} ${pageWord}${SEPARATOR}${entries.length} rules`;
  const lines = [
    verdict,
    `  ${paint.dim(`checked ${urls.join(" ")} · ${browserName}`)}`,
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
      lines.push(`    ${finding.path}: ${finding.message}`);
    }
    lines.push(
      "",
      failLine(paint, `${findings.length} findings`, "fix and rerun"),
    );
  }
  return lines.join("\n");
}

function agentText(findings: readonly CheckFinding[]): string {
  if (findings.length === 0) return "Clean: no findings";
  return findings
    .map(
      (finding) =>
        `${finding.rule}\t${finding.kind}\t${finding.path}\t${finding.message}\t${finding.url}\t${finding.variant}`,
    )
    .join("\n");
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
  entries: readonly RuleConfig[],
  axe: boolean,
): Promise<CheckFinding[]> {
  const page = await openPage();
  try {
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
    return collectVariant(page, url, variant, entries, axe);
  } finally {
    await page.close().catch(() => undefined);
  }
}

const JOB_LANES = 4;

async function collectAll(
  openPage: () => Promise<CheckPage>,
  urls: readonly string[],
  variants: readonly Variant[],
  entries: readonly RuleConfig[],
  axe: boolean,
): Promise<CheckFinding[]> {
  const jobs = urls.flatMap((url) =>
    variants.map((variant) => ({ url, variant })),
  );
  const perJob: CheckFinding[][] = jobs.map(() => []);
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
  for (const found of perJob) {
    for (const finding of found) {
      const key = `${finding.url}\n${finding.variant}\n${finding.rule}\n${finding.kind}\n${finding.path}\n${finding.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(finding);
    }
  }
  return findings;
}

export async function runCheck(
  args: Args,
  config: ResolvedConfig,
): Promise<Outcome> {
  const started = performance.now();
  const urls = effectiveUrls(args, config);
  const entries = effectiveRules(args, config);
  const variants = effectiveVariants(args, config);
  const browserName = args.browser ?? config.browser ?? "chromium";

  const { browser, openPage } = await launchPage(
    browserName,
    config.baseUrl,
    args.daemon,
  );

  let findings: CheckFinding[];
  try {
    findings = await collectAll(openPage, urls, variants, entries, args.axe);
  } finally {
    await browser.close();
  }

  const byRule: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  for (const finding of findings) {
    byRule[finding.rule] = (byRule[finding.rule] ?? 0) + 1;
    byKind[finding.kind] = (byKind[finding.kind] ?? 0) + 1;
  }
  const elapsedS = `${((performance.now() - started) / 1000).toPrecision(3)} s`;
  const ok = findings.length === 0;
  return {
    exitCode: ok ? 0 : 1,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok,
      command: "check",
      summary: {
        pages: urls.length,
        urls: [...urls],
        findings: findings.length,
        rules: entries.length,
        variants: variants.map((variant) => variant.name),
        browser: browserName,
        byRule,
        byKind,
      },
      findings,
    },
    text: (format, paint) =>
      format === "human"
        ? humanText(paint, findings, urls, entries, browserName, elapsedS)
        : agentText(findings),
  };
}
