// A sweep runs the page-wide design rules on one page under several
// variants (widths, forced colors, a color scheme, a direction) and
// holds what they find to a baseline of known findings. A finding the
// baseline doesn't list fails, and so does a listed one that no longer
// occurs, so a fixed problem can't come back unseen. A finding is
// named by its variant, rule, kind and element path, which stay put
// across runs and machines; its message is kept for the reader.

import { readFileSync } from "node:fs";

import {
  ACCEPT,
  baselineFailure,
  type BaselineOptions,
  baselinePaths,
  defaultVariant,
  settleBaseline,
  shownPath,
  writeFileAtomic,
} from "./baseline.ts";
import { processEnv } from "./env.ts";
import { finishAnimations } from "./freeze.ts";
import { count, failureMessage } from "./message.ts";
import {
  findRuleProblems,
  principleLine,
  type RuleDefaults,
  type RuleName,
  type RuleOptions,
  type RulesPage,
} from "./rules.ts";
import { settlePage } from "./settle.ts";

/** The slice of a page a sweep drives. */
export interface SweepPage extends RulesPage {
  setViewportSize(size: {
    readonly width: number;
    readonly height: number;
  }): Promise<void>;
  emulateMedia(options: {
    readonly colorScheme?: "light" | "dark" | "no-preference" | null;
    readonly forcedColors?: "active" | "none" | null;
  }): Promise<void>;
}

/** The page as the sweep found it, which an axis's reset returns to. */
export interface SweepStart {
  readonly viewport: { readonly width: number; readonly height: number } | null;
}

/**
 * One setting on one axis a sweep varies: the width 320, forced
 * colors, the dark scheme, right to left.
 */
export interface SweepAxis {
  /** The axis, which a variant sets once: `width`, `forced-colors`. */
  readonly axis: string;
  /** This setting, as the variant's name carries it: `320`, `forced`. */
  readonly name: string;
  /**
   * The rules a change on this axis can change. A variant reruns a
   * rule only when it sets one of the axes the rule lists differently
   * from every variant that ran it before.
   */
  readonly rules: readonly RuleName[];
  /**
   * `before-open` (default) for state that outlives a navigation, such
   * as the viewport or emulated media, so a page that measures itself
   * on mount sees it; `after-open` for state in the document.
   */
  readonly when?: "before-open" | "after-open";
  /** Puts the page in this setting. */
  apply(page: SweepPage, start: SweepStart): Promise<void>;
  /** Takes the page back to how the sweep found it on this axis. */
  reset(page: SweepPage, start: SweepStart): Promise<void>;
}

/** One combination of axis settings the sweep checks the page under. */
export interface SweepVariant {
  readonly axes: readonly SweepAxis[];
  /** The name findings carry. Default: the axes' names joined by `-`. */
  readonly name?: string;
  /** The rules to run here. Default: those this variant can change. */
  readonly rules?: readonly RuleName[];
}

/** A rule a sweep runs, on the page or on what a selector matches. */
export interface SweepRule {
  readonly rule: RuleName;
  /**
   * What to check, one group per match. Default the page, and for
   * `ring` each composite widget (listbox, grid, tablist, menu…).
   */
  readonly scope?: string;
  readonly options?: RuleOptions;
}

/** A finding left out of the sweep and its baseline, with the reason. */
export interface SweepIgnore {
  readonly variant?: string;
  readonly rule?: RuleName;
  readonly kind?: string;
  readonly path?: string;
  /** Why it's left out: it comes and goes, or differs by platform. */
  readonly reason: string;
}

/** Options for `sweepRules`, whose hooks get the page it was given. */
export interface SweepOptions<P extends SweepPage = SweepPage>
  extends BaselineOptions, RuleDefaults {
  /** The baseline's name, one per page: `checkout`. */
  readonly name: string;
  /** Default `overflow`, `borders`, `fits` and `ring`. */
  readonly rules?: readonly (RuleName | SweepRule)[];
  /**
   * The variants, in order; an axis alone is a variant of one axis.
   * Default one variant: the page as it is.
   */
  readonly variants?: readonly (SweepVariant | SweepAxis)[];
  /**
   * Loads the page again after a variant's `before-open` axes, so a
   * component that measures itself on mount sees the variant. Default
   * none: the page stays loaded and is only resized and restyled.
   */
  readonly open?: (page: P) => Promise<unknown>;
  /**
   * Waits the page out before the rules run. Default: finish finite
   * animations, stop infinite ones at their start, then wait the fonts
   * and two frames.
   */
  readonly settle?: (page: P) => Promise<unknown>;
  /** Findings to leave out, each with its reason. */
  readonly ignore?: readonly SweepIgnore[];
}

/** One finding as the sweep and its baseline name it. */
export interface SweepEntry {
  readonly variant: string;
  readonly rule: RuleName;
  readonly kind: string;
  readonly path: string;
  readonly message: string;
}

/** What a sweep that held found. */
export interface SweepReport {
  readonly name: string;
  /** The baseline file. */
  readonly path: string;
  /** `written` when it made the baseline, `updated` when it rewrote it. */
  readonly status: "held" | "written" | "updated";
  /** Every finding, in baseline order. */
  readonly findings: readonly SweepEntry[];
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

// What a change in the window's or a box's width can change: anything
// laid out, since a media or container query may restyle it.
const LAYOUT_RULES: readonly RuleName[] = [
  "overflow",
  "borders",
  "fits",
  "aligned",
  "pitch",
  "occluded",
  "target",
  "readable",
  "scroll",
  "images",
  "spacing",
  "tokens",
];

// Across a whole page one ring per widget is expected, so the ring
// rule counts each composite widget on its own.
const RING_GROUPS =
  "[role=listbox], [role=grid], [role=treegrid], [role=tree], [role=tablist], [role=menu], [role=menubar], [role=radiogroup]";

/**
 * The viewport width axis, at `height` (default: the height the page
 * had, else 720). It can change overflow, nested edges, text fit,
 * alignment and pitch.
 */
export function sweepWidth(
  width: number,
  options: { readonly height?: number } = {},
): SweepAxis {
  return {
    axis: "width",
    name: String(width),
    rules: LAYOUT_RULES,
    apply: (page, start) =>
      page.setViewportSize({
        width,
        height: options.height ?? start.viewport?.height ?? 720,
      }),
    reset: async (page, start) => {
      if (start.viewport) await page.setViewportSize(start.viewport);
    },
  };
}

/**
 * Forced colors, as Windows high contrast themes paint. They repaint
 * transparent outlines and borders, which can nest edges or add rings;
 * text and page width don't change.
 */
export function sweepForcedColors(): SweepAxis {
  return {
    axis: "forced-colors",
    name: "forced",
    rules: ["borders", "ring", "tokens"],
    apply: (page) => page.emulateMedia({ forcedColors: "active" }),
    reset: (page) => page.emulateMedia({ forcedColors: null }),
  };
}

/**
 * A color scheme. A theme changes backgrounds and edge colors, so
 * nested edges and rings; it moves no box.
 */
export function sweepColorScheme(scheme: "light" | "dark"): SweepAxis {
  return {
    axis: "color-scheme",
    name: scheme,
    rules: ["borders", "ring", "tokens", "images"],
    apply: (page) => page.emulateMedia({ colorScheme: scheme }),
    reset: (page) => page.emulateMedia({ colorScheme: null }),
  };
}

// Page side: the root's `dir`, keeping what it had, since a reset must
// put back a `dir` the page set itself.
function setDir(dir: string): void {
  const root = document.documentElement;
  if (!root.hasAttribute("data-plautus-dir"))
    root.setAttribute("data-plautus-dir", root.getAttribute("dir") ?? "");
  root.setAttribute("dir", dir);
}

function restoreDir(): void {
  const root = document.documentElement;
  const before = root.getAttribute("data-plautus-dir");
  if (before === null) return;
  if (before === "") root.removeAttribute("dir");
  else root.setAttribute("dir", before);
  root.removeAttribute("data-plautus-dir");
}

/**
 * The document's direction, set on the root element once the page is
 * open. It flips inline edges, so it can change overflow, text fit,
 * nested edges and alignment.
 */
export function sweepDir(dir: "ltr" | "rtl"): SweepAxis {
  return {
    axis: "dir",
    name: dir,
    rules: ["overflow", "fits", "borders", "aligned", "occluded", "scroll"],
    when: "after-open",
    apply: async (page) => {
      await page.evaluate(setDir, dir);
    },
    reset: async (page) => {
      await page.evaluate(restoreDir, undefined);
    },
  };
}

interface Variant {
  readonly name: string;
  readonly axes: readonly SweepAxis[];
  readonly rules: readonly RuleName[] | undefined;
}

function toVariant(variant: SweepVariant | SweepAxis): Variant {
  if (!("axes" in variant)) {
    return { name: variant.name, axes: [variant], rules: undefined };
  }
  const families = new Set<string>();
  for (const axis of variant.axes) {
    if (families.has(axis.axis))
      throw new Error(
        `plautus: a sweep variant sets the ${axis.axis} axis twice`,
      );
    families.add(axis.axis);
  }
  return {
    name:
      variant.name ??
      (variant.axes.map((axis) => axis.name).join("-") || "default"),
    axes: variant.axes,
    rules: variant.rules,
  };
}

function toRule(rule: RuleName | SweepRule): SweepRule {
  return typeof rule === "string" ? { rule } : rule;
}

// The settings a variant makes that can change `rule`. A variant whose
// settings match one that already ran the rule would find the same.
function signature(variant: Variant, rule: RuleName): string {
  return variant.axes
    .filter((axis) => axis.rules.includes(rule))
    .map((axis) => `${axis.axis}=${axis.name}`)
    .sort()
    .join(" ");
}

const keyOf = (entry: Omit<SweepEntry, "message">): string =>
  [entry.variant, entry.rule, entry.kind, entry.path].join(" | ");

function ignored(entry: SweepEntry, ignore: readonly SweepIgnore[]): boolean {
  return ignore.some(
    (match) =>
      (match.variant === undefined || match.variant === entry.variant) &&
      (match.rule === undefined || match.rule === entry.rule) &&
      (match.kind === undefined || match.kind === entry.kind) &&
      (match.path === undefined || match.path === entry.path),
  );
}

async function defaultSettle(page: SweepPage): Promise<void> {
  await finishAnimations(page);
  await settlePage(page);
}

const RULE_NAMES = new Set<string>([
  "aligned",
  "pitch",
  "fits",
  "borders",
  "overflow",
  "ring",
  "occluded",
  "states",
  "tokens",
  "spacing",
  "proximity",
  "target",
  "readable",
  "scroll",
  "images",
  "focus",
  "still",
  "order",
]);

function isRuleName(value: unknown): value is RuleName {
  return typeof value === "string" && RULE_NAMES.has(value);
}

function isEntry(value: unknown): value is SweepEntry {
  if (typeof value !== "object" || value === null) return false;
  const field = (name: string): unknown => Reflect.get(value, name);
  return (
    typeof field("variant") === "string" &&
    isRuleName(field("rule")) &&
    typeof field("kind") === "string" &&
    typeof field("path") === "string" &&
    typeof field("message") === "string"
  );
}

function parseSweepJson(bytes: Uint8Array, path: string): SweepEntry[] {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(parsed) || !parsed.every((entry) => isEntry(entry))) {
    throw new Error(
      `plautus: ${shownPath(path)} isn't a list of sweep findings`,
    );
  }
  return parsed;
}

function readStored(path: string): SweepEntry[] | undefined {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(path));
  } catch (error) {
    if (Reflect.get(Object(error), "code") === "ENOENT") return undefined;
    throw error;
  }
  return parseSweepJson(bytes, path);
}

const sorted = (entries: readonly SweepEntry[]): SweepEntry[] =>
  [...entries].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

// Sorted by name, one finding to an indented object, so a diff between
// two commits reads one finding at a time.
function sweepJson(entries: readonly SweepEntry[]): Uint8Array {
  const fields = sorted(entries).map(
    ({ variant, rule, kind, path, message }) => ({
      variant,
      rule,
      kind,
      path,
      message,
    }),
  );
  return new TextEncoder().encode(`${JSON.stringify(fields, null, 2)}\n`);
}

// Runs every variant and returns the findings by name, the first of
// each kept. Axes left set by one variant are reset before the next
// that doesn't set them, and all are reset at the end.
async function collectSweep<P extends SweepPage>(
  page: P,
  options: SweepOptions<P>,
): Promise<Map<string, SweepEntry>> {
  const rules = (options.rules ?? DEFAULT_RULES).map(toRule);
  const variants = (options.variants ?? [{ axes: [] }]).map(toVariant);
  const ignore = options.ignore ?? [];
  const settle = options.settle ?? defaultSettle;
  const start: SweepStart = { viewport: page.viewportSize() };
  const applied = new Map<string, SweepAxis>();
  const ran = rules.map(() => new Set<string>());
  const found = new Map<string, SweepEntry>();
  const setAxes = async (variant: Variant, when: string): Promise<void> => {
    for (const axis of variant.axes) {
      if ((axis.when ?? "before-open") !== when) continue;
      await axis.apply(page, start);
      applied.set(axis.axis, axis);
    }
  };
  const resetOthers = async (variant: Variant): Promise<void> => {
    for (const [family, axis] of applied) {
      if (variant.axes.some((own) => own.axis === family)) continue;
      await axis.reset(page, start);
      applied.delete(family);
    }
  };
  const runRule = async (variant: Variant, entry: SweepRule): Promise<void> => {
    const scope =
      entry.scope ?? (entry.rule === "ring" ? RING_GROUPS : undefined);
    const findings = await findRuleProblems(
      scope === undefined ? page : page.locator(scope),
      entry.rule,
      { ...options, ...entry.options },
    );
    for (const finding of findings) {
      const named: SweepEntry = { variant: variant.name, ...finding };
      const name = keyOf(named);
      if (!ignored(named, ignore) && !found.has(name)) found.set(name, named);
    }
  };
  try {
    for (const variant of variants) {
      await resetOthers(variant);
      await setAxes(variant, "before-open");
      if (options.open) await options.open(page);
      await setAxes(variant, "after-open");
      await settle(page);
      for (const [index, entry] of rules.entries()) {
        const seen = ran[index];
        const key = signature(variant, entry.rule);
        const runs = variant.rules
          ? variant.rules.includes(entry.rule)
          : seen !== undefined && !seen.has(key);
        seen?.add(key);
        if (runs) await runRule(variant, entry);
      }
    }
  } finally {
    for (const axis of applied.values()) await axis.reset(page, start);
  }
  return found;
}

// A body this long would bury the verdict; the artifact holds the rest.
const BODY_LINES = 24;

function entryLines(
  mark: string,
  entries: readonly SweepEntry[],
  withMessage: boolean,
): string[] {
  return entries.flatMap((entry) => [
    `  ${mark} ${keyOf(entry)}`,
    ...(withMessage ? [`      ${entry.message}`] : []),
  ]);
}

function sweepMessage(
  name: string,
  fresh: readonly SweepEntry[],
  stale: readonly SweepEntry[],
  artifact: string,
): string {
  const lines = [
    ...entryLines("+", fresh, true),
    ...entryLines("-", stale, false),
  ];
  const shown =
    lines.length > BODY_LINES
      ? [
          ...lines.slice(0, BODY_LINES - 1),
          `  and ${count(lines.length - BODY_LINES + 1)} more lines`,
        ]
      : lines;
  const principles = [
    ...new Set([...fresh, ...stale].map((entry) => principleLine(entry.rule))),
  ];
  const parts = [
    fresh.length > 0
      ? `${count(fresh.length)} new ${fresh.length === 1 ? "finding" : "findings"}`
      : "",
    stale.length > 0 ? `${count(stale.length)} no longer found` : "",
  ].filter(Boolean);
  return failureMessage(`sweepRules(${JSON.stringify(name)})`, {
    verdict: parts.join(", "),
    body: shown,
    footer: [
      `see ${artifact}`,
      fresh.length > 0
        ? `fix them, or for an intended design, ${ACCEPT}`
        : `${ACCEPT}, so they can't come back unseen`,
      principles.join(", "),
    ],
  });
}

/**
 * Runs the design rules on a page under each variant and holds the
 * findings to the baseline named `name`, beside the test file. The
 * first run writes it (outside `CI`); after that a finding it doesn't
 * list fails, and so does a listed one that no longer occurs.
 * `PLAUTUS_UPDATE=1` rewrites only the entries that moved, keeping
 * the rest as they were. Resolves with the findings when it holds;
 * rejects with a message naming each finding and its principle.
 */
export async function sweepRules<P extends SweepPage>(
  page: P,
  options: SweepOptions<P>,
): Promise<SweepReport> {
  const found = await collectSweep(page, options);
  const env = processEnv();
  const ignore = options.ignore ?? [];
  const paths = baselinePaths(
    options.testFile ?? Bun.main,
    options.name,
    "sweep",
    options.variant ?? defaultVariant("sweep", env),
  );
  const stored = (readStored(paths.baseline) ?? []).filter(
    (entry) => !ignored(entry, ignore),
  );
  const known = new Map(stored.map((entry) => [keyOf(entry), entry]));
  const fresh = [...found.values()].filter((entry) => !known.has(keyOf(entry)));
  const stale = stored.filter((entry) => !found.has(keyOf(entry)));
  // What an update writes: the stored entries that still occur, as they
  // were, so a message whose numbers drift doesn't churn the file.
  const merged = [
    ...stored.filter((entry) => found.has(keyOf(entry))),
    ...fresh,
  ];
  const state = settleBaseline(
    options.name,
    "sweep",
    sweepJson(merged),
    options,
    () => `${count(fresh.length)} new, ${count(stale.length)} gone`,
  );
  const findings = sorted([...found.values()]);
  if (state.status === "missing") {
    throw new Error(
      failureMessage(
        `sweepRules(${JSON.stringify(options.name)})`,
        baselineFailure(state),
      ),
    );
  }
  if (state.status === "written") {
    return {
      name: options.name,
      path: state.path,
      status: state.reason === "update" ? "updated" : "written",
      findings,
    };
  }
  if (fresh.length > 0 || stale.length > 0) {
    writeFileAtomic(state.artifactPath, sweepJson([...found.values()]));
    throw new Error(
      sweepMessage(options.name, fresh, stale, shownPath(state.artifactPath)),
    );
  }
  return { name: options.name, path: state.path, status: "held", findings };
}
