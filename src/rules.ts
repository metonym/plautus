// Design rules a page holds from the start, not only against its last
// accepted layout: shared edges, one row pitch, text that fits, no box
// drawn inside a box on the same layer, no sideways scroll, and one
// focus ring. Each rule ties to a design or accessibility principle,
// and a failure names it with the element and the numbers. Each check
// is one evaluate; cut-off text is then hovered, since a title set on
// hover or a tooltip in a portal only shows the full text then.

import type { ExpectMatcherState, MatcherReturnType } from "statius";

import { count, type Failure, failureMessage } from "./message.ts";
import {
  measureRules,
  type RuleEdge,
  type RuleName,
  type RuleProblem,
  type RuleRequest,
  type RuleResult,
} from "./rules-page.ts";

export type { RuleEdge, RuleName } from "./rules-page.ts";

/** The principle a rule enforces, which its failure names. */
export interface RulePrinciple {
  /** The matcher that holds a scope to the rule. */
  readonly matcher: string;
  /** The design idea, as a failure names it: `Alignment`. */
  readonly name: string;
  /** Where the idea comes from, short: `Gestalt continuity`. */
  readonly principle: string;
  /** The reference to read. */
  readonly source: string;
  /** What breaking it costs a reader, in a line. */
  readonly why: string;
}

/**
 * Every rule's principle: the name and source a failure prints after
 * its verdict, and the line it ends with.
 */
export const RULE_PRINCIPLES: Readonly<Record<RuleName, RulePrinciple>> = {
  aligned: {
    matcher: "toBeAligned",
    name: "Alignment",
    principle: "Gestalt continuity",
    source: "Gestalt law of good continuation (Wertheimer, 1923)",
    why: "edges that line up read as one group; one a pixel off reads as a mistake",
  },
  pitch: {
    matcher: "toKeepPitch",
    name: "Rhythm",
    principle: "Gestalt similarity",
    source: "Gestalt law of similarity (Wertheimer, 1923)",
    why: "rows at one pitch read as one list; a row off it reads as something else",
  },
  fits: {
    matcher: "toFitText",
    name: "Legibility",
    principle: "WCAG 1.4.4, 1.3.1",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/resize-text, https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships",
    why: "text cut off or spilling out can't be read, and cut text needs its full value in reach",
  },
  borders: {
    matcher: "toHaveNoNestedBorders",
    name: "Common region",
    principle: "Gestalt",
    source: "Gestalt law of common region (Palmer, 1992)",
    why: "a box groups what it holds; a box in a box on one layer groups nothing new",
  },
  overflow: {
    matcher: "toHaveNoPageOverflow",
    name: "Reflow",
    principle: "WCAG 1.4.10",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/reflow",
    why: "content reflows to the window, down to 320 px wide, without a sideways scroll",
  },
  ring: {
    matcher: "toHaveSingleRing",
    name: "Focus visible",
    principle: "WCAG 2.4.7",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/focus-visible",
    why: "one ring says where focus or the selection is; two say nothing",
  },
};

/** What every rule reads, settable once per suite with `setRuleDefaults`. */
export interface RuleDefaults {
  /**
   * Content hidden on purpose, which no rule checks: screen reader
   * text, a closed tooltip. Anything under `clip` or `clip-path` is
   * skipped too. Default `[hidden]`, `.sr-only`, `.visually-hidden`.
   */
  readonly hidden?: readonly string[];
  /** How far, in CSS px, a measure may miss and pass. Default 0.5. */
  readonly tolerance?: number;
  /**
   * Ids a framework generates on each mount, which a finding's path
   * steps past so it stays put across runs. Default React's `useId`
   * shapes; `null` trusts every id.
   */
  readonly unstableIds?: RegExp | null;
  /** Hashed class names a path leaves out. Default `svelte-` classes. */
  readonly unstableClasses?: RegExp | null;
  /**
   * Tooltips that can hold the full text of cut-off text once it is
   * hovered. Default `[role="tooltip"]`.
   */
  readonly tooltips?: string;
  /**
   * Elements that open a tooltip with their text on hover or focus,
   * so cut-off text inside one has its full value. Default none.
   */
  readonly tooltipTriggers?: string;
  /** How long a hover waits for the full text, in ms. Default 1,500. */
  readonly hoverTimeoutMs?: number;
}

interface ResolvedDefaults {
  readonly hidden: readonly string[];
  readonly tolerance: number;
  readonly unstableIds: RegExp | null;
  readonly unstableClasses: RegExp | null;
  readonly tooltips: string;
  readonly tooltipTriggers: string;
  readonly hoverTimeoutMs: number;
}

const BUILT_IN: ResolvedDefaults = {
  hidden: ["[hidden]", ".sr-only", ".visually-hidden"],
  tolerance: 0.5,
  unstableIds: /^:r[\da-z]*:$|^«r[\da-z]*»$/,
  unstableClasses: /^svelte-/,
  tooltips: '[role="tooltip"]',
  tooltipTriggers: "",
  hoverTimeoutMs: 1500,
};

// The suite's defaults: one object a setup file sets once, so every
// matcher, `findRuleProblems` and `sweepRules` read the same.
const suite: { defaults: ResolvedDefaults } = { defaults: BUILT_IN };

function resolve(base: ResolvedDefaults, over: RuleDefaults): ResolvedDefaults {
  return {
    hidden: over.hidden ?? base.hidden,
    tolerance: over.tolerance ?? base.tolerance,
    unstableIds:
      over.unstableIds === undefined ? base.unstableIds : over.unstableIds,
    unstableClasses:
      over.unstableClasses === undefined
        ? base.unstableClasses
        : over.unstableClasses,
    tooltips: over.tooltips ?? base.tooltips,
    tooltipTriggers: over.tooltipTriggers ?? base.tooltipTriggers,
    hoverTimeoutMs: over.hoverTimeoutMs ?? base.hoverTimeoutMs,
  };
}

/**
 * Sets what every rule reads for the rest of the process, over the
 * built-in defaults: call it once in a suite's setup. A call replaces
 * the last one, and options passed to a matcher win over both.
 */
export function setRuleDefaults(defaults: RuleDefaults): void {
  suite.defaults = resolve(BUILT_IN, defaults);
}

/** A rule's own options, beside the defaults any call may override. */
export interface RuleOptions extends RuleDefaults {
  /** `toBeAligned`: the edge the elements share. */
  readonly edge?: RuleEdge;
  /**
   * `toBeAligned`: `true` measures the text and icons, `false` the
   * border box. Default: the text of an element with its own text on
   * an inline edge, else the box.
   */
  readonly ink?: boolean;
  /** `toKeepPitch`: the grid the pitch is a multiple of. Default 4. */
  readonly grid?: number;
  /**
   * `toKeepPitch`: rows to leave out. `toHaveSingleRing`: child
   * components whose rings the scope doesn't own.
   */
  readonly skip?: string;
  /** `toHaveNoPageOverflow`: a page taller than the window fails too. */
  readonly vertical?: boolean;
}

/** Options for `toBeAligned`. */
export interface AlignedOptions extends RuleDefaults {
  /** The edge the elements share. */
  readonly edge: RuleEdge;
  /**
   * `true` measures the text and icons, `false` the border box.
   * Default: the text of an element with its own text on an inline
   * edge, else the box.
   */
  readonly ink?: boolean;
}

/** Options for `toKeepPitch`. */
export interface PitchOptions extends RuleDefaults {
  /** The grid the pitch is a multiple of, in CSS px. Default 4. */
  readonly grid?: number;
  /** Rows to leave out, such as a group header. */
  readonly skip?: string;
}

/** Options for `toHaveNoPageOverflow`. */
export interface PageOverflowOptions extends RuleDefaults {
  /** A page taller than the window fails too. Default `false`. */
  readonly vertical?: boolean;
}

/** Options for `toHaveSingleRing`. */
export interface SingleRingOptions extends RuleDefaults {
  /** Child components whose rings the scope doesn't own. */
  readonly skip?: string;
}

/** One problem a rule found; `kind` and `path` stay put across runs. */
export interface RuleFinding {
  readonly rule: RuleName;
  readonly kind: string;
  /** A short CSS path to the element, or `page`. */
  readonly path: string;
  /** What was measured, naming the element and the numbers. */
  readonly message: string;
}

/** The slice of a locator the rules use. */
export interface RulesLocator {
  evaluateAll<R, A>(
    fn: (elements: Element[], arg: A) => R,
    arg: A,
  ): Promise<Awaited<R>>;
  or(other: RulesLocator): RulesLocator;
  page(): RulesPage;
  hover(options?: {
    readonly force?: boolean;
    readonly timeout?: number;
  }): Promise<void>;
}

/** The slice of a page the rules use. */
export interface RulesPage {
  locator(selector: string): RulesLocator;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<Awaited<R>>;
  waitForFunction<R, A>(
    fn: (arg: A) => R,
    arg: A,
    options?: { readonly timeout?: number; readonly polling?: number },
  ): Promise<unknown>;
  viewportSize(): { readonly width: number; readonly height: number } | null;
  readonly mouse: { move(x: number, y: number): Promise<void> };
}

/** What a rule checks: a page, a locator, or several locators. */
export type RuleScope = RulesPage | RulesLocator | readonly RulesLocator[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLocator(value: unknown): value is RulesLocator {
  return (
    isRecord(value) &&
    typeof value["evaluateAll"] === "function" &&
    typeof value["page"] === "function"
  );
}

function isPage(value: unknown): value is RulesPage {
  return (
    isRecord(value) &&
    typeof value["locator"] === "function" &&
    isRecord(value["mouse"])
  );
}

function isScope(value: unknown): value is RuleScope {
  return (
    isLocator(value) ||
    isPage(value) ||
    (Array.isArray(value) && value.every((item) => isLocator(item)))
  );
}

function request(
  rule: RuleName,
  options: RuleOptions,
  settings: ResolvedDefaults,
): RuleRequest {
  return {
    rule,
    tolerance: settings.tolerance,
    ...(options.edge === undefined ? {} : { edge: options.edge }),
    ...(options.ink === undefined ? {} : { ink: options.ink }),
    ...(options.grid === undefined ? {} : { grid: options.grid }),
    ...(options.vertical === undefined ? {} : { vertical: options.vertical }),
    ...(options.skip === undefined ? {} : { skip: options.skip }),
    hidden: settings.hidden.join(", "),
    unstableIds: settings.unstableIds?.source ?? "",
    unstableClasses: settings.unstableClasses?.source ?? "",
    tooltipTriggers: settings.tooltipTriggers,
  };
}

// The page side of a hover: the text grew to fit, or a title, an
// aria-label or a tooltip opened by this hover holds it. A tooltip
// marked stale was open before the hover, so it doesn't count.
function fullTextShown([id, text, selector]: readonly [
  string,
  string,
  string,
]): boolean {
  const el = document.querySelector(`[data-plautus-hover="${id}"]`);
  if (!el) return false;
  // The box grew to show it all, as a collapsed side rail does.
  if (el.clientWidth >= 1 && el.scrollWidth - el.clientWidth <= 1) return true;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const at = node;
    if (
      ["title", "aria-label"].some((name) =>
        at.getAttribute(name)?.includes(text),
      )
    )
      return true;
  }
  return (
    selector !== "" &&
    [...document.querySelectorAll(selector)].some(
      (tip) =>
        !tip.hasAttribute("data-plautus-stale") &&
        tip.checkVisibility({ visibilityProperty: true }) &&
        !!tip.textContent?.replace(/\s+/g, " ").includes(text),
    )
  );
}

function markStale(selector: string): void {
  if (selector === "") return;
  for (const tip of document.querySelectorAll(selector))
    tip.setAttribute("data-plautus-stale", "");
}

function tooltipsClosed(selector: string): boolean {
  return (
    selector === "" ||
    [...document.querySelectorAll(selector)].every(
      (tip) =>
        tip.hasAttribute("data-plautus-stale") ||
        !tip.checkVisibility({ visibilityProperty: true }),
    )
  );
}

function clearStale(): void {
  for (const tip of document.querySelectorAll("[data-plautus-stale]"))
    tip.removeAttribute("data-plautus-stale");
}

function clearMarks(): void {
  for (const el of document.querySelectorAll(
    "[data-plautus-stale], [data-plautus-hover]",
  )) {
    el.removeAttribute("data-plautus-stale");
    el.removeAttribute("data-plautus-hover");
  }
}

// Hovers the text the measure marked and waits for its full value. A
// tooltip already open belongs to an earlier element and doesn't count.
// The pointer goes back to the bottom-right corner, and the tooltip
// this hover opened closes before the next hover, since one still
// closing may cover the next text and stay open under the pointer.
async function fullTextOnHover(
  page: RulesPage,
  hover: { readonly id: string; readonly full: string },
  settings: ResolvedDefaults,
): Promise<boolean> {
  const timeout = settings.hoverTimeoutMs;
  const tooltips = settings.tooltips;
  await page.evaluate(markStale, tooltips);
  // `force`, since an overlay that ignores the pointer may cover the
  // text, and the element under the pointer still passes the hover on.
  const hovered = await page
    .locator(`[data-plautus-hover="${hover.id}"]`)
    .hover({ force: true, timeout })
    .then(
      () => true,
      () => false,
    );
  const found =
    hovered &&
    (await page
      .waitForFunction(
        fullTextShown,
        [hover.id, hover.full, tooltips] as const,
        {
          timeout,
          polling: 50,
        },
      )
      .then(
        () => true,
        () => false,
      ));
  const viewport = page.viewportSize();
  if (viewport) await page.mouse.move(viewport.width - 1, viewport.height - 1);
  await page
    .waitForFunction(tooltipsClosed, tooltips, { timeout, polling: 50 })
    .catch(() => undefined);
  await page.evaluate(clearStale, undefined);
  return found;
}

interface Collected {
  readonly checked: number;
  readonly summary: string;
  readonly findings: readonly RuleFinding[];
}

function toLocator(scope: RuleScope): RulesLocator {
  if (isLocator(scope)) return scope;
  if (isPage(scope)) return scope.locator(":root");
  const [first, ...rest] = scope;
  if (first === undefined) throw new Error("plautus: no locators to check");
  return rest.reduce((all, next) => all.or(next), first);
}

function pageOf(scope: RuleScope, locator: RulesLocator): RulesPage {
  return isPage(scope) && !isLocator(scope) ? scope : locator.page();
}

// One evaluate measures the rule; truncated text then gets its hovers.
// A finding repeated word for word is one finding, since `or` locators
// can reach one element twice.
async function collect(
  scope: RuleScope,
  rule: RuleName,
  options: RuleOptions,
): Promise<Collected> {
  const settings = resolve(suite.defaults, options);
  const locator = toLocator(scope);
  const result: RuleResult = await locator.evaluateAll(
    measureRules,
    request(rule, options, settings),
  );
  const problems: RuleProblem[] = [...result.problems];
  if (result.hover.length > 0) {
    const page = pageOf(scope, locator);
    try {
      for (const hover of result.hover) {
        if (!(await fullTextOnHover(page, hover, settings)))
          problems.push(hover.problem);
      }
    } finally {
      await page.evaluate(clearMarks, undefined);
    }
  }
  const seen = new Set<string>();
  const findings: RuleFinding[] = [];
  for (const problem of problems) {
    if (seen.has(problem.message)) continue;
    seen.add(problem.message);
    findings.push({ rule, ...problem });
  }
  return { checked: result.checked, summary: result.summary, findings };
}

/**
 * Runs one rule on a scope and returns what it found instead of
 * failing, so a sweep can report every finding at once. A scope with
 * nothing to check returns none.
 */
export async function findRuleProblems(
  scope: RuleScope,
  rule: RuleName,
  options: RuleOptions = {},
): Promise<RuleFinding[]> {
  const { findings } = await collect(scope, rule, options);
  return [...findings];
}

// The principle, as every plautus matcher ends its message with one:
// the last dim footer line, so a reader finds it in the same place.
export function principleLine(rule: RuleName): string {
  const entry = RULE_PRINCIPLES[rule];
  return `${entry.name} (${entry.principle})`;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${count(n)} ${n === 1 ? one : many}`;

function verdict(
  rule: RuleName,
  outcome: Collected,
  options: RuleOptions,
): string {
  const { findings, checked } = outcome;
  const n = findings.length;
  const of = (kinds: (finding: RuleFinding) => boolean) =>
    findings.filter(kinds).length;
  switch (rule) {
    case "aligned": {
      const total = checked + of((f) => f.kind === "no text");
      return `${count(n)} of ${plural(total, "element")} off the ${options.edge ?? "inline-start"} edge`;
    }
    case "pitch":
      return `${count(n)} of ${plural(checked, "pitch", "pitches")} break the rhythm`;
    case "fits": {
      const paths = new Set(findings.map((f) => f.path)).size;
      return `${count(Math.min(paths, checked))} of ${plural(checked, "text element")} don't fit`;
    }
    case "borders":
      return `${count(n)} of ${plural(checked, "box", "boxes")} with an edge sit in another`;
    case "overflow": {
      const ways = [
        of((f) => f.kind === "scrolls sideways") > 0 ? "sideways" : "",
        of((f) => f.kind === "scrolls down") > 0 ? "down" : "",
      ].filter(Boolean);
      return `The page scrolls ${ways.join(" and ")}`;
    }
    case "ring": {
      const groups = of((f) => f.kind === "rings");
      const rings = of((f) => f.kind === "ring");
      return groups === 1
        ? `${count(rings)} rings where 1 is allowed`
        : `${plural(groups, "group")} show more than one ring`;
    }
  }
}

// A page broken in many places would fill the screen, so the body
// stops at this many lines and counts the rest.
const BODY_LINES = 16;

function body(findings: readonly RuleFinding[]): string[] {
  const lines = findings.map((finding) => `  ${finding.message}`);
  if (lines.length <= BODY_LINES) return lines;
  return [
    ...lines.slice(0, BODY_LINES - 1),
    `  and ${count(lines.length - BODY_LINES + 1)} more`,
  ];
}

// An aligned set needs two elements to share an edge; every other rule
// needs one thing to measure, so a scope that matched nothing fails.
const LEAST: Readonly<Record<RuleName, number>> = {
  aligned: 2,
  pitch: 1,
  fits: 1,
  borders: 1,
  overflow: 1,
  ring: 1,
};

function ruleFailure(
  rule: RuleName,
  outcome: Collected,
  options: RuleOptions,
): { readonly pass: boolean; readonly failure: Failure } {
  const least = LEAST[rule];
  const entry = RULE_PRINCIPLES[rule];
  if (outcome.findings.length > 0) {
    return {
      pass: false,
      failure: {
        verdict: verdict(rule, outcome, options),
        body: body(outcome.findings),
        footer: [entry.why, principleLine(rule)],
      },
    };
  }
  if (outcome.checked < least) {
    return {
      pass: false,
      failure: {
        verdict: `Found ${count(outcome.checked)} ${outcome.summary} to check`,
        qualifier: `needs ${least}`,
        footer: "check the scope, or wait for the page to render",
      },
    };
  }
  return {
    pass: true,
    failure: {
      mark: "pass",
      verdict: `${entry.name} holds`,
      qualifier: `${count(outcome.checked)} ${outcome.summary}`,
      footer: principleLine(rule),
    },
  };
}

function matchRule(
  state: ExpectMatcherState,
  received: unknown,
  rule: RuleName,
  options: RuleOptions,
  expected = "",
): MatcherReturnType | Promise<MatcherReturnType> {
  const name = RULE_PRINCIPLES[rule].matcher;
  const hint = state.utils.matcherHint(name, "received", expected, {
    isNot: state.isNot,
  });
  if (!isScope(received)) {
    return {
      pass: false,
      name,
      actual: received,
      message: () =>
        failureMessage(hint, {
          verdict: `${name} measures a page, a locator, or locators`,
          footer: "pass the page, or the locator for what to hold",
        }),
    };
  }
  return collect(received, rule, options).then(
    (outcome): MatcherReturnType => {
      const { pass, failure } = ruleFailure(rule, outcome, options);
      return {
        pass,
        name,
        actual: outcome.findings,
        message: () => failureMessage(hint, failure),
      };
    },
    (error: unknown): MatcherReturnType => {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        pass: false,
        name,
        actual: received,
        message: () =>
          failureMessage(hint, {
            verdict: `Couldn't measure ${RULE_PRINCIPLES[rule].name.toLowerCase()}`,
            body: [`  ${reason.replace(/^plautus: /, "")}`],
          }),
      };
    },
  );
}

function toBeAligned(
  this: ExpectMatcherState,
  received: unknown,
  options: AlignedOptions,
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "aligned", options, "options");
}

function toKeepPitch(
  this: ExpectMatcherState,
  received: unknown,
  options: PitchOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "pitch", options);
}

function toFitText(
  this: ExpectMatcherState,
  received: unknown,
  options: RuleDefaults = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "fits", options);
}

function toHaveNoNestedBorders(
  this: ExpectMatcherState,
  received: unknown,
  options: RuleDefaults = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "borders", options);
}

function toHaveNoPageOverflow(
  this: ExpectMatcherState,
  received: unknown,
  options: PageOverflowOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "overflow", options);
}

function toHaveSingleRing(
  this: ExpectMatcherState,
  received: unknown,
  options: SingleRingOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "ring", options);
}

/**
 * The design rule matchers for `expect.extend`. Each holds a page, a
 * locator, or locators to one rule, in one evaluate, and a failure
 * names the principle, each offending element by a short CSS path, and
 * what was measured. A scope with nothing to measure fails.
 *
 * - `toBeAligned({ edge, ink, tolerance })`: the elements share an edge.
 * - `toKeepPitch({ grid, skip, tolerance })`: rows keep one pitch.
 * - `toFitText({ tolerance })`: no text overflows or is cut, and cut
 *   text holds its full value, at rest or on hover.
 * - `toHaveNoNestedBorders()`: no edged box sits in another on the
 *   same background.
 * - `toHaveNoPageOverflow({ vertical })`: the page doesn't scroll
 *   sideways.
 * - `toHaveSingleRing({ skip })`: each group holds at most one focus
 *   or selection ring.
 */
export const ruleMatchers: {
  readonly toBeAligned: typeof toBeAligned;
  readonly toKeepPitch: typeof toKeepPitch;
  readonly toFitText: typeof toFitText;
  readonly toHaveNoNestedBorders: typeof toHaveNoNestedBorders;
  readonly toHaveNoPageOverflow: typeof toHaveNoPageOverflow;
  readonly toHaveSingleRing: typeof toHaveSingleRing;
} = {
  toBeAligned,
  toKeepPitch,
  toFitText,
  toHaveNoNestedBorders,
  toHaveNoPageOverflow,
  toHaveSingleRing,
};
