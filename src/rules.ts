// Design rules a page holds from the start, not only against its last
// accepted layout: shared edges, one row pitch, text that fits, no box
// drawn inside a box on the same layer, no sideways scroll, and one
// focus ring. Each rule ties to a design or accessibility principle,
// and a failure names it with the element and the numbers. Each check
// is one evaluate; cut-off text is then hovered, since a title set on
// hover or a tooltip in a portal only shows the full text then.

import { contrastRatio } from "./a11y.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import { count, cssColor, type Failure, failureMessage } from "./message.ts";
import {
  type Box,
  isStepped,
  measureRules,
  type RuleBox,
  type RuleEdge,
  type RuleLook,
  type RuleMark,
  type RuleName,
  type RuleProblem,
  type RuleRequest,
  type RuleResult,
  type RuleStep,
  type RuleTokens,
  type SteppedRule,
} from "./rules-page.ts";
import { settlePage } from "./settle.ts";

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
 * Every rule by its name, the one a sweep, the CLI and a finding use:
 * the matcher that spells it for `expect`, and the principle, source
 * and cost a failure ends with.
 */
export const RULES: Readonly<Record<RuleName, RulePrinciple>> = {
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
  clickable: {
    matcher: "toBeClickable",
    name: "Operability",
    principle: "WCAG 2.5.8, Fitts's law",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum, Fitts's law (Fitts, 1954)",
    why: "a click lands on what covers a control, not on the control it shows",
  },
  states: {
    matcher: "toHoldBoxAcrossStates",
    name: "Stability",
    principle: "nothing moves under the user",
    source: "https://web.dev/articles/cls",
    why: "a box that moves on hover, focus or press moves what the pointer aims at",
  },
  tokens: {
    matcher: "toUseTokens",
    name: "Consistency",
    principle: "Nielsen #4",
    source:
      "https://www.nngroup.com/articles/consistency-and-standards/ (Nielsen, 1994)",
    why: "a value off the tokens is a one-off that drifts from every other screen",
  },
  spacing: {
    matcher: "toFollowSpacingScale",
    name: "Rhythm",
    principle: "spacing scale",
    source: "a modular spacing scale, as design systems set one in 4 px steps",
    why: "space on one scale repeats; a step off it reads as a mistake",
  },
  proximity: {
    matcher: "toGroupByProximity",
    name: "Proximity",
    principle: "Gestalt proximity",
    source: "Gestalt law of proximity (Wertheimer, 1923)",
    why: "what sits close reads as one group, so groups need more space between them than inside",
  },
  target: {
    matcher: "toHaveTargetSize",
    name: "Target size",
    principle: "WCAG 2.5.8, Fitts's law",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum, Fitts's law (Fitts, 1954)",
    why: "a small target beside another is slow to hit, and a miss lands on its neighbor",
  },
  readable: {
    matcher: "toHaveReadableText",
    name: "Legibility",
    principle: "WCAG 1.4.8",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation",
    why: "small text strains the eye, and a long line loses the reader at each return",
  },
  scroll: {
    matcher: "toHaveNoStrayScroll",
    name: "Clarity",
    principle: "no accidental affordances",
    source: "signifiers (Norman, The Design of Everyday Things, 2013)",
    why: "a scrollbar that scrolls a few pixels promises content that isn't there",
  },
  images: {
    matcher: "toHaveSharpImages",
    name: "Fidelity",
    principle: "an image at its own pixels",
    source: "https://web.dev/articles/serve-responsive-images",
    why: "an upscaled image blurs, a stretched one distorts, and an oversized one costs bytes nobody sees",
  },
  focus: {
    matcher: "toShowFocus",
    name: "Focus visible",
    principle: "WCAG 2.4.7, 1.4.11, 2.4.11",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/focus-visible, https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast, https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum",
    why: "a keyboard user finds focus only by its change, and only where nothing covers it",
  },
  still: {
    matcher: "toHoldStill",
    name: "Stability",
    principle: "CLS",
    source: "https://web.dev/articles/cls",
    why: "content that moves once shown loses the reader's place, or takes the wrong click",
  },
  order: {
    matcher: "toFollowReadingOrder",
    name: "Meaningful sequence",
    principle: "WCAG 2.4.3, 1.3.2",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/focus-order, https://www.w3.org/WAI/WCAG22/Understanding/meaningful-sequence",
    why: "Tab that jumps around the screen loses a keyboard user",
  },
  motion: {
    matcher: "toRespectReducedMotion",
    name: "Reduced motion",
    principle: "WCAG 2.3.3",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions",
    why: "animation the user asked to reduce still moves what they cannot stop",
  },
  touch: {
    matcher: "toWorkOnTouch",
    name: "Operability",
    principle: "WCAG 1.4.13",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus",
    why: "a control that only shows on hover hides from touch and keyboard users",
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
  /** Total time one batch of hover probes may spend, in ms. Default 10,000. */
  readonly hoverBudgetMs?: number;
}

interface ResolvedDefaults {
  readonly hidden: readonly string[];
  readonly tolerance: number;
  readonly unstableIds: RegExp | null;
  readonly unstableClasses: RegExp | null;
  readonly tooltips: string;
  readonly tooltipTriggers: string;
  readonly hoverTimeoutMs: number;
  readonly hoverBudgetMs: number;
}

const BUILT_IN: ResolvedDefaults = {
  hidden: ["[hidden]", ".sr-only", ".visually-hidden"],
  tolerance: 0.5,
  unstableIds: /^:r[\da-z]*:$|^«r[\da-z]*»$/,
  unstableClasses: /^svelte-/,
  tooltips: '[role="tooltip"]',
  tooltipTriggers: "",
  hoverTimeoutMs: 1500,
  hoverBudgetMs: 10_000,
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
    hoverBudgetMs: over.hoverBudgetMs ?? base.hoverBudgetMs,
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
  /** `toHoldBoxAcrossStates`: the states to force. */
  readonly states?: readonly RuleState[];
  /** `toUseTokens`: the colors allowed. */
  readonly colors?: readonly string[];
  /** `toUseTokens`: the font sizes allowed, in px or as CSS lengths. */
  readonly fontSizes?: readonly (number | string)[];
  /** `toUseTokens`: the line heights allowed: a ratio, or a CSS length. */
  readonly lineHeights?: readonly (number | string)[];
  /** `toUseTokens`: the font weights allowed. */
  readonly fontWeights?: readonly number[];
  /** `toUseTokens`: the root's custom properties are tokens too. */
  readonly fromRoot?: boolean;
  /** `toFollowSpacingScale`: the steps, in CSS px. */
  readonly scale?: readonly number[];
  /** `toGroupByProximity`: the items in each group. */
  readonly items?: string;
  /**
   * `toGroupByProximity`: how many times wider the gap between
   * groups must be than the widest gap inside either. Default 2.
   */
  readonly ratio?: number;
  /** `toHaveTargetSize`: the least width and height, in CSS px. */
  readonly min?: number;
  /** `toHaveReadableText`: the smallest text, in CSS px. */
  readonly minPx?: number;
  /** `toHaveReadableText`: the longest line, in characters; 0 is off. */
  readonly maxLineChars?: number;
  /** `toHaveNoStrayScroll`: the most a stray scroll moves, in CSS px. */
  readonly maxPx?: number;
  /**
   * `toShowFocus`, `toFollowReadingOrder`: the most focus stops;
   * `toWorkOnTouch`: the most hidden controls probed.
   */
  readonly max?: number;
  /** `toHoldStill`: how long the page holds still, in ms. */
  readonly ms?: number;
}

/** A state `toHoldBoxAcrossStates` forces on an element. */
export type RuleState =
  "hover" | "focus" | "active" | "focus-visible" | "focus-within";

/** Options for `toHoldBoxAcrossStates`. */
export interface StatesOptions extends RuleDefaults {
  /** The states to force, one at a time. Default hover, focus, active. */
  readonly states?: readonly RuleState[];
}

/** Options for `toUseTokens`; a kind left out isn't checked. */
export interface TokensOptions extends RuleDefaults {
  /** The colors allowed, as any CSS color. */
  readonly colors?: readonly string[];
  /** The font sizes allowed: px, or a CSS length such as `1rem`. */
  readonly fontSizes?: readonly (number | string)[];
  /** The line heights allowed: a ratio such as 1.5, or a CSS length. */
  readonly lineHeights?: readonly (number | string)[];
  /** The font weights allowed. */
  readonly fontWeights?: readonly number[];
  /**
   * The root's custom properties are tokens too: each color a color,
   * each length a size or line height, each number a weight or ratio.
   * Default `false`.
   */
  readonly fromRoot?: boolean;
}

/** Options for `toFollowSpacingScale`. */
export interface SpacingOptions extends RuleDefaults {
  /**
   * The steps padding, margin and gap may take, in CSS px.
   * Default 0, 2, 4, 8, 12, 16, 24, 32, 40, 48, 64, 80, 96.
   */
  readonly scale?: readonly number[];
}

/** Options for `toGroupByProximity`. */
export interface ProximityOptions extends RuleDefaults {
  /** The items in each group. Default its children. */
  readonly items?: string;
  /**
   * How many times wider the gap between groups must be than the
   * widest gap inside either. Default 2.
   */
  readonly ratio?: number;
}

/** Options for `toHaveTargetSize`. */
export interface TargetSizeOptions extends RuleDefaults {
  /** The least width and height, in CSS px. Default 24. */
  readonly min?: number;
}

/** Options for `toHaveReadableText`. */
export interface ReadableOptions extends RuleDefaults {
  /** The smallest text, in CSS px. Default 12. */
  readonly minPx?: number;
  /** The longest line of prose, in characters; 0 is off. Default 80. */
  readonly maxLineChars?: number;
}

/** Options for `toHaveNoStrayScroll`. */
export interface StrayScrollOptions extends RuleDefaults {
  /** The most a stray scroll moves, in CSS px. Default 4. */
  readonly maxPx?: number;
}

/** Options for `toWorkOnTouch`. */
export interface TouchOptions extends RuleDefaults {
  /**
   * The most hidden controls to probe with a forced hover. Default
   * every one.
   */
  readonly max?: number;
}

/** Options for `toShowFocus` and `toFollowReadingOrder`. */
export interface TabOptions extends RuleDefaults {
  /** The most focus stops to Tab through. Default every one. */
  readonly max?: number;
}

/** Options for `toHoldStill`. */
export interface HoldStillOptions extends RuleDefaults {
  /** How long the page must hold still, in ms. Default 300. */
  readonly ms?: number;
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
  /** `toShowFocus` and `toFollowReadingOrder` press Tab. */
  readonly keyboard?: { press(key: string): Promise<void> };
  /** `toHoldBoxAcrossStates` forces states through DevTools. */
  context?(): {
    newCDPSession(page: RulesPage): Promise<RulesCdpSession>;
  };
}

/** The slice of a DevTools session `toHoldBoxAcrossStates` uses. */
export interface RulesCdpSession {
  send(
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ): Promise<unknown>;
  detach(): Promise<void>;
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

// Tokens cross into the page as CSS values, since only the page can
// compute them: a bare number is px for a font size and a ratio for a
// line height, as CSS reads one.
function tokensOf(options: RuleOptions): RuleTokens {
  const css = (
    values: readonly (number | string)[] | undefined,
    unit: string,
  ): readonly string[] | null =>
    values === undefined
      ? null
      : values.map((value) =>
          typeof value === "number" ? `${value}${unit}` : value,
        );
  return {
    colors: options.colors ?? null,
    fontSizes: css(options.fontSizes, "px"),
    lineHeights: css(options.lineHeights, ""),
    fontWeights: css(options.fontWeights, ""),
    fromRoot: options.fromRoot ?? false,
  };
}

function request(
  rule: RuleName,
  options: RuleOptions,
  settings: ResolvedDefaults,
): RuleRequest {
  // The page treats a ratio of 0 or less as unset, so a bad one would
  // pass as the default instead of failing where it was written.
  if (options.ratio !== undefined && !(options.ratio > 0))
    throw new Error(
      `plautus: ${RULES[rule].matcher}: ratio is how many times wider the gap between groups must be, so it is above 0, not ${options.ratio}`,
    );
  return {
    rule,
    tolerance: settings.tolerance,
    ...(options.edge === undefined ? {} : { edge: options.edge }),
    ...(options.ink === undefined ? {} : { ink: options.ink }),
    ...(options.grid === undefined ? {} : { grid: options.grid }),
    ...(options.vertical === undefined ? {} : { vertical: options.vertical }),
    ...(options.skip === undefined ? {} : { skip: options.skip }),
    ...(options.max === undefined ? {} : { max: options.max }),
    ...(rule === "tokens" ? { tokens: tokensOf(options) } : {}),
    ...(options.scale === undefined ? {} : { scale: options.scale }),
    ...(options.items === undefined ? {} : { items: options.items }),
    ...(options.ratio === undefined ? {} : { ratio: options.ratio }),
    ...(options.min === undefined ? {} : { min: options.min }),
    ...(options.minPx === undefined ? {} : { minPx: options.minPx }),
    ...(options.maxLineChars === undefined
      ? {}
      : { maxLineChars: options.maxLineChars }),
    ...(options.maxPx === undefined ? {} : { maxPx: options.maxPx }),
    hidden: settings.hidden.join(", "),
    unstableIds: settings.unstableIds?.source ?? "",
    unstableClasses: settings.unstableClasses?.source ?? "",
    tooltipTriggers: settings.tooltipTriggers,
  };
}

// The page side of a hover: the text grew to fit, or a title, an
// aria-label or a tooltip opened by this hover holds it. A tooltip
// marked stale was open before the hover, so it doesn't count.
// Self-contained, as every function statius evaluates must be.
async function waitFullTextShown([id, text, selector, timeoutMs]: readonly [
  string,
  string,
  string,
  number,
]): Promise<{ readonly found: boolean; readonly tip: boolean }> {
  const deadline = performance.now() + timeoutMs;
  const tipOpen = (): boolean =>
    selector !== "" &&
    [...document.querySelectorAll(selector)].some(
      (tip) =>
        !tip.hasAttribute("data-plautus-stale") &&
        tip.checkVisibility({ visibilityProperty: true }),
    );
  for (;;) {
    const el = document.querySelector(`[data-plautus-hover="${id}"]`);
    if (el) {
      // The box grew to show it all, as a collapsed side rail does.
      if (el.clientWidth >= 1 && el.scrollWidth - el.clientWidth <= 1)
        return { found: true, tip: tipOpen() };
      let held = false;
      for (
        let node: Element | null = el;
        node && !held;
        node = node.parentElement
      )
        held = ["title", "aria-label"].some((name) =>
          node?.getAttribute(name)?.includes(text),
        );
      if (held) return { found: true, tip: tipOpen() };
      if (
        selector !== "" &&
        [...document.querySelectorAll(selector)].some(
          (tip) =>
            !tip.hasAttribute("data-plautus-stale") &&
            tip.checkVisibility({ visibilityProperty: true }) &&
            !!tip.textContent?.replace(/\s+/g, " ").includes(text),
        )
      )
        return { found: true, tip: true };
    }
    if (performance.now() >= deadline) return { found: false, tip: tipOpen() };
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(50, deadline - performance.now())),
    );
  }
}

// Marks the tooltips open right now as stale. A tooltip hidden
// in the DOM shows on hover, so it stays unmarked and can
// count for that hover.
function markStale(selector: string): void {
  if (selector === "") return;
  for (const tip of document.querySelectorAll(selector))
    if (tip.checkVisibility({ visibilityProperty: true }))
      tip.setAttribute("data-plautus-stale", "");
}

async function waitTooltipsClosed([selector, timeoutMs]: readonly [
  string,
  number,
]): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const closed = [...document.querySelectorAll(selector)].every(
      (tip) =>
        tip.hasAttribute("data-plautus-stale") ||
        !tip.checkVisibility({ visibilityProperty: true }),
    );
    if (closed || performance.now() >= deadline) return;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(50, deadline - performance.now())),
    );
  }
}

function clearMarks(): void {
  for (const el of document.querySelectorAll(
    "[data-plautus-stale], [data-plautus-hover]",
  )) {
    el.removeAttribute("data-plautus-stale");
    el.removeAttribute("data-plautus-hover");
  }
}

// Races one page-side wait against a node-side timer, so a page
// with frozen timers cannot stall the probe.
async function waited<T>(
  work: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  const { promise, resolve } = Promise.withResolvers<T>();
  const timer = setTimeout(() => resolve(fallback), ms);
  work.then(
    (value) => {
      clearTimeout(timer);
      resolve(value);
    },
    () => {
      clearTimeout(timer);
      resolve(fallback);
    },
  );
  return promise;
}

// Hovers the text the measure marked and waits for its full value. A
// tooltip already open belongs to an earlier element and doesn't count.
// A hover that opened a tooltip sends the pointer to the corner and
// waits for it to close; the next hover moves straight from here.
// Stale marks clear once for the batch, in appendHoverProblems.
async function fullTextOnHover(
  page: RulesPage,
  hover: { readonly id: string; readonly full: string },
  settings: ResolvedDefaults,
  timeout: number,
): Promise<boolean> {
  const tooltips = settings.tooltips;
  if (tooltips !== "")
    await page.evaluate(markStale, tooltips).catch(() => undefined);
  // `force`, since an overlay that ignores the pointer may cover the
  // text, and the element under the pointer still passes the hover on.
  const hovered = await page
    .locator(`[data-plautus-hover="${hover.id}"]`)
    .hover({ force: true, timeout })
    .then(
      () => true,
      () => false,
    );
  if (!hovered) return false;
  const { found, tip } = await waited(
    page.evaluate(waitFullTextShown, [
      hover.id,
      hover.full,
      tooltips,
      timeout,
    ] as const),
    timeout + 100,
    { found: false, tip: false },
  );
  if (tip) {
    const viewport = page.viewportSize();
    if (viewport)
      await page.mouse
        .move(viewport.width - 1, viewport.height - 1)
        .catch(() => undefined);
    await waited(
      page.evaluate(waitTooltipsClosed, [tooltips, timeout] as const),
      timeout + 100,
      undefined,
    );
  }
  return found;
}

interface Collected {
  readonly checked: number;
  readonly summary: string;
  readonly findings: readonly RuleFinding[];
  /** How many past `max` went unchecked. */
  readonly past: number;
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

const px = (n: number): string => `${Math.round(n * 100) / 100}px`;

// How a box changed, in the words a reader looks for, so a message
// needs no arithmetic: what grew, and which way it moved. Empty unless
// it moved more than `tolerance`.
function boxChange(from: Box, to: Box, tolerance: number): string[] {
  const change: string[] = [];
  const dw = to.right - to.left - (from.right - from.left);
  const dh = to.bottom - to.top - (from.bottom - from.top);
  const dx = to.left - from.left;
  const dy = to.top - from.top;
  if (Math.abs(dw) > tolerance)
    change.push(`${dw > 0 ? "grows" : "shrinks"} ${px(Math.abs(dw))} wide`);
  if (Math.abs(dh) > tolerance)
    change.push(`${dh > 0 ? "grows" : "shrinks"} ${px(Math.abs(dh))} tall`);
  if (Math.abs(dx) > tolerance)
    change.push(`moves ${px(Math.abs(dx))} ${dx > 0 ? "right" : "left"}`);
  if (Math.abs(dy) > tolerance)
    change.push(`moves ${px(Math.abs(dy))} ${dy > 0 ? "down" : "up"}`);
  return change;
}

interface Steps {
  readonly page: RulesPage;
  readonly locator: RulesLocator;
  readonly request: RuleRequest;
  readonly options: RuleOptions;
}

// The steps that read the scope run on its locator; the rest need only
// the page, since they find their element by its mark, or read the
// focused one.
function stepOf(
  steps: Steps,
  step: RuleStep,
  id?: number,
  mark?: number,
): Promise<RuleResult> {
  const scoped = step === "mark" || step === "boxes";
  const on = scoped ? steps.locator : steps.page.locator(":root");
  return on.evaluateAll(measureRules, {
    ...steps.request,
    step,
    ...(id === undefined ? {} : { id }),
    ...(mark === undefined ? {} : { mark }),
  });
}

const field = (value: unknown, name: string): unknown =>
  Reflect.get(Object(value), name);

// Forces each state on each element through DevTools'
// `CSS.forcePseudoState`, which only Chromium has, and compares the
// element's box and its siblings' to their boxes at rest.
async function holdStates(steps: Steps): Promise<RuleResult> {
  const { page, request: req } = steps;
  const states = steps.options.states ?? ["hover", "focus", "active"];
  if (!page.context)
    throw new Error(
      "plautus: toHoldBoxAcrossStates forces states through the page's DevTools session, and this page has no context()",
    );
  const session = await page.context().newCDPSession(page);
  const { marks = [] } = await stepOf(steps, "mark");
  const problems: RuleProblem[] = [];
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const doc = await session.send("DOM.getDocument", { depth: 0 });
    const root = field(field(doc, "root"), "nodeId");
    for (const mark of marks) {
      const found = await session.send("DOM.querySelector", {
        nodeId: root,
        selector: `[data-plautus-mark="${mark.id}"]`,
      });
      const nodeId = field(found, "nodeId");
      if (typeof nodeId !== "number" || nodeId === 0) continue;
      for (const state of states) {
        await session.send("CSS.forcePseudoState", {
          nodeId,
          forcedPseudoClasses: [state],
        });
        let boxes: readonly RuleBox[];
        try {
          ({ boxes = [] } = await stepOf(steps, "rects", mark.id));
        } finally {
          await session.send("CSS.forcePseudoState", {
            nodeId,
            forcedPseudoClasses: [],
          });
        }
        const moved = statesMoved(mark, boxes, req.tolerance);
        if (moved.length > 0)
          problems.push({
            kind: `moves on ${state}`,
            path: mark.path,
            message: `${mark.path} on :${state}: ${moved.join("; ")}`,
          });
      }
    }
  } finally {
    await stepOf(steps, "clear");
    await session.send("CSS.disable").catch(() => undefined);
    await session.send("DOM.disable").catch(() => undefined);
    await session.detach();
  }
  return { checked: marks.length, problems, summary: "elements", hover: [] };
}

// Forces hover on each hidden control's ancestors through DevTools,
// which only Chromium has, and names the controls that only that
// hover shows and a real focus does not: touch gets no tap target
// until something is hovered, and neither does the keyboard.
// The most DevTools commands one session has in flight: a chain of
// ancestors is rarely longer, and the socket queues the rest.
const CDP_IN_FLIGHT = 32;

async function workOnTouch(steps: Steps): Promise<RuleResult> {
  const { page } = steps;
  if (!page.context)
    throw new Error(
      "plautus: toWorkOnTouch forces hover through the page's DevTools session, and this page has no context()",
    );
  // Only touch maps commands, so the rest of rules.ts loads without it.
  const { mapLimit } = await import("./bounded.ts");
  const session = await page.context().newCDPSession(page);
  const { marks = [], past = 0 } = await stepOf(steps, "mark");
  const problems: RuleProblem[] = [];
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const doc = await session.send("DOM.getDocument", { depth: 0 });
    const root = field(field(doc, "root"), "nodeId");
    // Controls share most of their ancestors, so each one's node is
    // looked up once for the whole run, not once per control.
    const nodeIds = new Map<number, number | undefined>();
    const nodeIdOf = async (id: number): Promise<number | undefined> => {
      if (nodeIds.has(id)) return nodeIds.get(id);
      const found = await session.send("DOM.querySelector", {
        nodeId: root,
        selector: `[data-plautus-mark="${id}"]`,
      });
      const nodeId = field(found, "nodeId");
      const known =
        typeof nodeId === "number" && nodeId !== 0 ? nodeId : undefined;
      nodeIds.set(id, known);
      return known;
    };
    const shownAfter = async (
      id: number,
      step: "shown" | "focusShown",
    ): Promise<boolean> => {
      const { boxes = [] } = await stepOf(steps, step, id);
      const self = boxes.find((box) => box.key === "self");
      return (
        self !== undefined &&
        self.box.right > self.box.left &&
        self.box.bottom > self.box.top
      );
    };
    let checked = 0;
    for (const mark of marks) {
      if (mark.ancestors === undefined) continue;
      checked++;
      if (mark.shown) continue;
      // DevTools runs a session's commands in order, so a chain's are
      // sent together rather than waiting out a round trip each.
      const chain = (
        await mapLimit([mark.id, ...mark.ancestors], CDP_IN_FLIGHT, nodeIdOf)
      ).filter((nodeId) => nodeId !== undefined);
      const force = (classes: string[]) =>
        mapLimit(chain, CDP_IN_FLIGHT, (nodeId) =>
          session.send("CSS.forcePseudoState", {
            nodeId,
            forcedPseudoClasses: classes,
          }),
        );
      let hoverShown = false;
      try {
        await force(["hover"]);
        hoverShown = await shownAfter(mark.id, "shown");
      } finally {
        await force([]).catch(() => undefined);
      }
      if (!hoverShown) continue;
      if (await shownAfter(mark.id, "focusShown")) continue;
      problems.push({
        kind: "hover-only control",
        path: mark.path,
        message: `${mark.path} shows only on hover, so touch and keyboard users get no control until something is hovered`,
      });
    }
    return { checked, problems, summary: "controls", hover: [], past };
  } finally {
    await stepOf(steps, "clear");
    await session.send("CSS.disable").catch(() => undefined);
    await session.send("DOM.disable").catch(() => undefined);
    await session.detach();
  }
}

function statesMoved(
  mark: RuleMark,
  boxes: readonly RuleBox[],
  tolerance: number,
): string[] {
  const moved: string[] = [];
  const self = boxes.find((box) => box.key === "self");
  const own = self ? boxChange(mark.box, self.box, tolerance) : [];
  if (own.length > 0) moved.push(`its box ${own.join(", ")}`);
  for (const sibling of mark.siblings) {
    const now = boxes.find((box) => box.key === sibling.key);
    const change = now ? boxChange(sibling.box, now.box, tolerance) : [];
    if (change.length > 0) moved.push(`${sibling.path} ${change.join(", ")}`);
  }
  return moved;
}

// Tabs through the marked elements from the first, as a keyboard user
// arrives: focused by script, then Shift+Tab and Tab, so the browser
// shows focus as it does for keys. Stops when every mark was reached,
// focus leaves the page, or a mark comes round again, then runs
// `beforeClear` while the marks are on. Resolves with how many stops
// past `max` went unmarked.
async function tabThrough(
  steps: Steps,
  visit: (active: NonNullable<RuleResult["active"]>, mark: RuleMark) => void,
  beforeClear?: () => Promise<void>,
): Promise<number> {
  const keyboard = steps.page.keyboard;
  if (!keyboard)
    throw new Error("plautus: Tab needs the page's keyboard, page.keyboard");
  const { marks = [], past = 0 } = await stepOf(steps, "mark");
  try {
    const first = marks[0];
    if (!first) return past;
    // A field takes Tab in every browser, so the key is tried on a mark
    // that isn't one when there is such a mark.
    const probe = marks.find((mark) => !mark.field) ?? first;
    const key = await tabKey(steps, keyboard, probe.id);
    if (!key)
      throw new Error(
        `plautus: neither Tab nor Alt+Tab reached ${probe.path}, one of ${count(marks.length)} elements that take focus`,
      );
    await tabInto(steps, keyboard, key, first.id);
    const seen = new Set<number>();
    for (let presses = 0; presses < marks.length * 2 + 10; presses++) {
      const { active } = await stepOf(steps, "active");
      if (!active) break;
      const mark = marks[active.id];
      if (mark) {
        if (seen.has(mark.id)) break;
        seen.add(mark.id);
        visit(active, mark);
        if (seen.size === marks.length) break;
      }
      await keyboard.press(key);
    }
    await beforeClear?.();
  } finally {
    await stepOf(steps, "clear");
  }
  return past;
}

async function tabInto(
  steps: Steps,
  keyboard: NonNullable<RulesPage["keyboard"]>,
  key: string,
  id: number,
): Promise<number> {
  await stepOf(steps, "focus", id);
  await keyboard.press(key.replace("Tab", "Shift+Tab"));
  await keyboard.press(key);
  const { active } = await stepOf(steps, "active");
  return active?.id ?? -1;
}

// The key that moves focus to every control. WebKit, as Safari does
// by default, tabs only to fields, and Alt+Tab (Option) reaches the
// rest; the key that brings focus back to a control that isn't a field
// is the one.
async function tabKey(
  steps: Steps,
  keyboard: NonNullable<RulesPage["keyboard"]>,
  id: number,
): Promise<string | null> {
  for (const key of ["Tab", "Alt+Tab"])
    if ((await tabInto(steps, keyboard, key, id)) === id) return key;
  return null;
}
// The change focus makes, weighed by WCAG contrast between the pixels
// it repaints and what they showed before, since a change shows only
// by that contrast: an outline or a ring against
// what lies under it, a border against the old border, a background
// against the old one. The browser's own `auto` ring always shows.
function focusChange(
  rest: RuleLook,
  on: RuleLook,
): { readonly ratio: number; readonly what: string } | null {
  const ratio = (fg: string, bg: string): number =>
    contrastRatio(fg, bg) ?? contrastRatio(fg, rest.fill) ?? 1;
  const color = (value: string): string => cssColor(value);
  const changes: { ratio: number; what: string }[] = [];
  const o = on.outline;
  const r = rest.outline;
  const drawn = (line: RuleLook["outline"]): boolean =>
    line.style !== "none" &&
    line.width > 0 &&
    !/^rgba\(.*, 0\)$/.test(line.color);
  if (
    drawn(o) &&
    (!drawn(r) ||
      o.color !== r.color ||
      o.width !== r.width ||
      o.offset !== r.offset)
  ) {
    const under =
      drawn(r) && r.offset === o.offset
        ? r.color
        : o.offset < 0
          ? rest.fill
          : rest.backdrop;
    changes.push(
      o.style === "auto"
        ? { ratio: Infinity, what: "the browser's focus ring" }
        : {
            ratio: ratio(o.color, under),
            what: `an outline ${px(o.width)} ${color(o.color)} over ${color(under)}`,
          },
    );
  }
  // Every new layer counts, because a double ring can carry its
  // contrast in a later layer while an earlier one matches the fill.
  for (const shadow of on.shadows) {
    const before = rest.shadows.some(
      (was) => was.color === shadow.color && was.inset === shadow.inset,
    );
    if (before) continue;
    const under = shadow.inset ? rest.fill : rest.backdrop;
    changes.push({
      ratio: ratio(shadow.color, under),
      what: `a box-shadow ${color(shadow.color)} over ${color(under)}`,
    });
  }
  if (on.ink && on.ink !== "transparent" && on.ink !== rest.ink) {
    const under = rest.ink && rest.ink !== "transparent" ? rest.ink : rest.fill;
    changes.push({
      ratio: ratio(on.ink, under),
      what: `an icon ${color(on.ink)} over ${color(under)}`,
    });
  }
  for (const [at, side] of on.borders.entries()) {
    const was = rest.borders[at];
    if (!was || side.width === 0) continue;
    if (side.color === was.color && side.width === was.width) continue;
    const under = was.width > 0 ? was.color : rest.fill;
    changes.push({
      ratio: ratio(side.color, under),
      what: `a border ${color(side.color)} where it was ${color(under)}`,
    });
  }
  if (on.fill !== rest.fill)
    changes.push({
      ratio: ratio(on.fill, rest.fill),
      what: `a background ${color(on.fill)} where it was ${color(rest.fill)}`,
    });
  return changes.reduce<{ ratio: number; what: string } | null>(
    (best, change) => (!best || change.ratio > best.ratio ? change : best),
    null,
  );
}

// The strongest change focus makes on the element or on any part that
// can draw its ring. A part with no look at rest, as a ::before given
// content only on focus, is held to what showed there before: the
// element's own fill and backdrop.
interface Shown {
  readonly ratio: number;
  readonly what: string;
}

// invariant: a part with no look at rest is held to a blank one.
function restOf(rest: RuleLook, part: NonNullable<RuleLook["parts"]>[number]) {
  return (
    rest.parts?.find((other) => other.who === part.who)?.look ?? {
      outline: { style: "none", width: 0, color: "transparent", offset: 0 },
      shadows: [],
      borders: part.look.borders.map(() => ({
        width: 0,
        color: "transparent",
      })),
      fill: part.look.backdrop,
      backdrop: part.look.backdrop,
    }
  );
}

// The strongest change focus makes on the element or on any part that
// can draw its ring, frames left out: a frame's ring counts only once
// no other stop in it is seen to draw it. A part with no look at rest,
// as a ::before given content only on focus, is held to what showed
// there before: the element's own fill and backdrop.
function focusShown(rest: RuleLook, on: RuleLook): Shown | null {
  let best = focusChange(rest, on);
  for (const part of on.parts ?? []) {
    if (part.frame !== undefined) continue;
    const change = focusChange(restOf(rest, part), part.look);
    if (change && (!best || change.ratio > best.ratio))
      best = { ratio: change.ratio, what: `${change.what} on ${part.who}` };
  }
  return best;
}

// The frames focus changes, strongest first, each with its look at
// rest, so a probe can ask whether another stop changes it too.
function framesShown(
  rest: RuleLook,
  on: RuleLook,
): (Shown & { readonly frame: number; readonly rest: RuleLook })[] {
  return (on.parts ?? [])
    .flatMap((part) => {
      if (part.frame === undefined) return [];
      const was = restOf(rest, part);
      const change = focusChange(was, part.look);
      return change
        ? [
            {
              ratio: change.ratio,
              what: `${change.what} on ${part.who}`,
              frame: part.frame,
              rest: was,
            },
          ]
        : [];
    })
    .toSorted((a, b) => b.ratio - a.ratio);
}

// invariant: WCAG 1.4.11's ratio for the parts of a focus indicator.
const FOCUS_RATIO = 3;

function shownProblem(path: string, change: Shown | null): RuleProblem[] {
  if (!change)
    return [
      {
        kind: "no focus change",
        path,
        message: `${path}: focus changes no outline, box-shadow, border, background or icon, on it or on a part that fits it`,
      },
    ];
  if (change.ratio < FOCUS_RATIO)
    return [
      {
        kind: "faint focus",
        path,
        message: `${path}: focus shows ${change.what}, ${change.ratio.toFixed(2)}:1, under ${FOCUS_RATIO}:1`,
      },
    ];
  return [];
}

async function showFocus(steps: Steps): Promise<RuleResult> {
  // One row of problems per stop, in Tab order, so a stop whose frame
  // is probed after the pass keeps its place.
  const rows: RuleProblem[][] = [];
  const probes: {
    readonly row: number;
    readonly path: string;
    readonly mark: number;
    readonly change: Shown | null;
    readonly frames: ReturnType<typeof framesShown>;
  }[] = [];
  const past = await tabThrough(
    steps,
    (active, mark) => {
      const change = mark.look ? focusShown(mark.look, active.look) : null;
      const frames = mark.look ? framesShown(mark.look, active.look) : [];
      const short = !change || change.ratio < FOCUS_RATIO;
      const row: RuleProblem[] = [];
      if (short && frames.some((f) => !change || f.ratio > change.ratio))
        probes.push({
          row: rows.length,
          path: active.path,
          mark: mark.id,
          change,
          frames,
        });
      else row.push(...shownProblem(active.path, change));
      if (active.coveredBy)
        row.push({
          kind: "focus covered",
          path: active.path,
          message: `${active.path}: focused, and ${active.coveredBy} covers all of it`,
        });
      rows.push(row);
    },
    async () => {
      // A frame draws this stop's ring unless another stop it holds
      // lights it too with no ring of its own: then it marks the
      // group, not the stop.
      for (const probe of probes) {
        let best = probe.change;
        for (const frame of probe.frames) {
          if (best && frame.ratio <= best.ratio) continue;
          const { looks = [] } = await stepOf(
            steps,
            "frame",
            frame.frame,
            probe.mark,
          );
          // Another stop that lights the frame too leaves it this
          // stop's ring only when it shows a ring of its own, as a
          // field's clear button does.
          const shared = looks.some(
            (look) =>
              focusChange(frame.rest, look.frame) !== null &&
              (focusChange(look.rest, look.on)?.ratio ?? 0) < FOCUS_RATIO,
          );
          if (shared) continue;
          best = frame;
        }
        rows[probe.row]?.unshift(...shownProblem(probe.path, best));
      }
    },
  );
  return {
    checked: rows.length,
    problems: rows.flat(),
    summary: "focus stops",
    hover: [],
    past,
  };
}

// Tab order against where each stop sits: top to bottom, then along
// the row in its direction. Two stops share a row when their boxes
// overlap by more than half a line, or half the shorter box, so a tall
// field and a short button on one line are one row whatever
// their alignment.
async function readingOrder(steps: Steps): Promise<RuleResult> {
  const tolerance = steps.request.tolerance;
  const order: RuleMark[] = [];
  const past = await tabThrough(steps, (_active, mark) => {
    order.push(mark);
  });
  const problems: RuleProblem[] = [];
  for (const [at, next] of order.entries()) {
    const last = order[at - 1];
    if (!last) continue;
    const rise = last.box.top - next.box.top;
    const overlap =
      Math.min(last.box.bottom, next.box.bottom) -
      Math.max(last.box.top, next.box.top);
    const shorter = Math.min(
      last.box.bottom - last.box.top,
      next.box.bottom - next.box.top,
    );
    const sameRow =
      overlap > Math.min(Math.max(last.row, next.row), shorter / 2);
    const back = last.rtl
      ? next.box.right - last.box.right
      : last.box.left - next.box.left;
    const where = !sameRow
      ? rise > 0
        ? `sits ${px(rise)} above it`
        : ""
      : back > tolerance
        ? `sits ${px(back)} before it on its row`
        : "";
    if (where)
      problems.push({
        kind: "out of order",
        path: next.path,
        message: `${next.path}: Tab reaches it after ${last.path}, but it ${where}`,
      });
  }
  return {
    checked: order.length,
    problems,
    summary: "focus stops",
    hover: [],
    past,
  };
}

// Reads every box once the page settled, waits, and reads them again,
// since anything that moved in between moved under the reader.
async function holdStill(steps: Steps): Promise<RuleResult> {
  const ms = steps.options.ms ?? 300;
  await settlePage(steps.page);
  const { boxes: before = [] } = await stepOf(steps, "boxes");
  await new Promise((resolve) => setTimeout(resolve, ms));
  const { boxes: after = [] } = await stepOf(steps, "boxes");
  const now = new Map(after.map((box) => [box.key, box]));
  const problems: RuleProblem[] = [];
  for (const box of before) {
    const later = now.get(box.key);
    const change = later
      ? boxChange(box.box, later.box, steps.request.tolerance)
      : [];
    if (change.length > 0)
      problems.push({
        kind: "moves",
        path: box.path,
        message: `${box.path}: ${change.join(", ")} in ${ms}ms`,
      });
  }
  return { checked: before.length, problems, summary: "elements", hover: [] };
}

function runSteps(rule: SteppedRule, steps: Steps): Promise<RuleResult> {
  switch (rule) {
    case "states":
      return holdStates(steps);
    case "focus":
      return showFocus(steps);
    case "order":
      return readingOrder(steps);
    case "still":
      return holdStill(steps);
    case "touch":
      return workOnTouch(steps);
  }
}

async function appendHoverProblems(
  page: RulesPage,
  hover: RuleResult["hover"],
  settings: ResolvedDefaults,
  problems: RuleProblem[],
): Promise<void> {
  const started = performance.now();
  try {
    for (const entry of hover) {
      const remaining = settings.hoverBudgetMs - (performance.now() - started);
      if (remaining <= 0) {
        problems.push(entry.problem);
        continue;
      }
      const timeout = Math.min(settings.hoverTimeoutMs, remaining);
      if (!(await fullTextOnHover(page, entry, settings, timeout)))
        problems.push(entry.problem);
    }
  } finally {
    const viewport = page.viewportSize();
    if (viewport)
      await page.mouse
        .move(viewport.width - 1, viewport.height - 1)
        .catch(() => undefined);
    await page.evaluate(clearMarks, undefined).catch(() => undefined);
  }
}

async function appendHoverProblemsByRule(
  page: RulesPage,
  hover: RuleResult["hover"],
  fallback: RuleName,
  settingsFor: (rule: RuleName) => ResolvedDefaults,
  problems: RuleProblem[],
): Promise<void> {
  const byRule = new Map<RuleName, RuleResult["hover"]>();
  for (const entry of hover) {
    const rule = entry.problem.rule ?? fallback;
    const group = byRule.get(rule) ?? [];
    group.push(entry);
    byRule.set(rule, group);
  }
  for (const [rule, entries] of byRule)
    await appendHoverProblems(page, entries, settingsFor(rule), problems);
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
  const req = request(rule, options, settings);
  const result: RuleResult = isStepped(rule)
    ? await runSteps(rule, {
        page: pageOf(scope, locator),
        locator,
        request: req,
        options,
      })
    : await locator.evaluateAll(measureRules, req);
  const problems: RuleProblem[] = [...result.problems];
  if (result.hover.length > 0)
    await appendHoverProblems(
      pageOf(scope, locator),
      result.hover,
      settings,
      problems,
    );
  const seen = new Set<string>();
  const findings: RuleFinding[] = [];
  for (const problem of problems) {
    if (seen.has(problem.message)) continue;
    seen.add(problem.message);
    findings.push({ rule, ...problem });
  }
  return {
    checked: result.checked,
    summary: result.summary,
    findings,
    past: result.past ?? 0,
  };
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

/** One rule in a batch: its name and the options it is held to. */
export interface RuleJob {
  readonly rule: RuleName;
  readonly options?: RuleOptions;
}

/**
 * Runs several rules on a scope in one page measurement where
 * they rest, so a sweep or a CLI check pays one walk for the
 * page-wide set. Stepped rules run as they do alone, after.
 */
export async function findRuleProblemsMany(
  scope: RuleScope,
  jobs: readonly RuleJob[],
): Promise<RuleFinding[]> {
  const findings: RuleFinding[] = [];
  const resting = jobs.filter((job) => !isStepped(job.rule));
  const first = resting[0];
  if (first) {
    const locator = toLocator(scope);
    const requests = resting.map((job) => {
      const options = job.options ?? {};
      return request(job.rule, options, resolve(suite.defaults, options));
    });
    const firstOptions = first.options ?? {};
    const result: RuleResult = await locator.evaluateAll(measureRules, {
      ...request(
        first.rule,
        firstOptions,
        resolve(suite.defaults, firstOptions),
      ),
      jobs: requests,
    });
    const problems: RuleProblem[] = [...result.problems];
    if (result.hover.length > 0) {
      const settingsByRule = new Map(
        resting.map((job) => [
          job.rule,
          resolve(suite.defaults, job.options ?? {}),
        ]),
      );
      await appendHoverProblemsByRule(
        pageOf(scope, locator),
        result.hover,
        first.rule,
        (rule) => settingsByRule.get(rule) ?? resolve(suite.defaults, {}),
        problems,
      );
    }
    const seen = new Set<string>();
    for (const problem of problems) {
      if (seen.has(problem.message)) continue;
      seen.add(problem.message);
      findings.push({
        kind: problem.kind,
        path: problem.path,
        message: problem.message,
        rule: problem.rule ?? first.rule,
      });
    }
  }
  for (const job of jobs) {
    if (isStepped(job.rule))
      findings.push(
        ...(await findRuleProblems(scope, job.rule, job.options ?? {})),
      );
  }
  return findings;
}

/**
 * The principle as one line, so every matcher ends its message with
 * the same footer a reader learns to look for.
 */
export function principleLine(rule: RuleName): string {
  const entry = RULES[rule];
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
    case "clickable":
      return `${count(n)} of ${plural(checked, "control")} covered`;
    case "states":
      return `${count(paths(findings))} of ${plural(checked, "element")} move on ${(options.states ?? ["hover", "focus", "active"]).join(", ")}`;
    case "touch":
      return `${count(n)} of ${plural(checked, "control")} shown only on hover`;
    case "tokens":
      return `${plural(n, "value")} off the tokens`;
    case "spacing":
      return `${count(n)} of ${plural(checked, "element")} off the spacing scale`;
    case "proximity":
      return `${count(n)} of ${plural(checked, "group")} too close to another`;
    case "target":
      return `${count(n)} of ${plural(checked, "target")} too small and too close`;
    case "readable": {
      const small = of((f) => f.kind === "small text");
      const long = of((f) => f.kind === "long lines");
      return [
        small > 0
          ? `${count(small)} of ${plural(checked, "text element")} too small`
          : "",
        long > 0 ? `${plural(long, "block")} with lines too long` : "",
      ]
        .filter(Boolean)
        .join(", ");
    }
    case "scroll":
      return `${plural(n, "stray scroll")} of a few pixels`;
    case "images": {
      const kinds = ["upscaled", "stretched", "oversized"]
        .map((kind) => ({ kind, n: of((f) => f.kind === kind) }))
        .filter(({ n: some }) => some > 0)
        .map(({ kind, n: some }) => `${count(some)} ${kind}`);
      return `${kinds.join(", ")} of ${plural(checked, "image")}`;
    }
    case "focus":
      return `${count(paths(findings))} of ${plural(checked, "focus stop")} hard to see`;
    case "still":
      return `${count(n)} of ${plural(checked, "element")} moved in ${options.ms ?? 300}ms`;
    case "order":
      return `${count(n)} of ${plural(checked, "focus stop")} out of reading order`;
    case "motion":
      return `${count(n)} of ${plural(checked, "element")} animate under reduced motion`;
  }
}

const paths = (findings: readonly RuleFinding[]): number =>
  new Set(findings.map((finding) => finding.path)).size;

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
  clickable: 1,
  states: 1,
  tokens: 1,
  spacing: 1,
  proximity: 2,
  target: 1,
  readable: 1,
  scroll: 1,
  images: 1,
  focus: 1,
  still: 1,
  order: 2,
  motion: 1,
  touch: 1,
};

function ruleFailure(
  rule: RuleName,
  outcome: Collected,
  options: RuleOptions,
): { readonly pass: boolean; readonly failure: Failure } {
  const least = LEAST[rule];
  const entry = RULES[rule];
  // A cap that cut the check is said in every message, so a pass on
  // the first `max` isn't read as a pass on the whole scope.
  const past =
    outcome.past > 0
      ? `${count(outcome.past)} more past max ${options.max} not checked`
      : "";
  if (outcome.findings.length > 0) {
    return {
      pass: false,
      failure: {
        verdict: verdict(rule, outcome, options),
        body: body(outcome.findings),
        footer: [past, entry.why, principleLine(rule)].filter(Boolean),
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
      qualifier: [`${count(outcome.checked)} ${outcome.summary}`, past]
        .filter(Boolean)
        .join(", "),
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
  const name = RULES[rule].matcher;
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
            verdict: `Couldn't measure ${RULES[rule].name.toLowerCase()}`,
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

function toBeClickable(
  this: ExpectMatcherState,
  received: unknown,
  options: RuleDefaults = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "clickable", options);
}

function toHoldBoxAcrossStates(
  this: ExpectMatcherState,
  received: unknown,
  options: StatesOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "states", options);
}

function toUseTokens(
  this: ExpectMatcherState,
  received: unknown,
  options: TokensOptions,
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "tokens", options, "options");
}

function toFollowSpacingScale(
  this: ExpectMatcherState,
  received: unknown,
  options: SpacingOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "spacing", options);
}

function toGroupByProximity(
  this: ExpectMatcherState,
  received: unknown,
  options: ProximityOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "proximity", options);
}

function toHaveTargetSize(
  this: ExpectMatcherState,
  received: unknown,
  options: TargetSizeOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "target", options);
}

function toHaveReadableText(
  this: ExpectMatcherState,
  received: unknown,
  options: ReadableOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "readable", options);
}

function toHaveNoStrayScroll(
  this: ExpectMatcherState,
  received: unknown,
  options: StrayScrollOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "scroll", options);
}

function toHaveSharpImages(
  this: ExpectMatcherState,
  received: unknown,
  options: RuleDefaults = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "images", options);
}

function toShowFocus(
  this: ExpectMatcherState,
  received: unknown,
  options: TabOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "focus", options);
}

function toHoldStill(
  this: ExpectMatcherState,
  received: unknown,
  options: HoldStillOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "still", options);
}

function toFollowReadingOrder(
  this: ExpectMatcherState,
  received: unknown,
  options: TabOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "order", options);
}

function toRespectReducedMotion(
  this: ExpectMatcherState,
  received: unknown,
  options: RuleDefaults = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "motion", options);
}

function toWorkOnTouch(
  this: ExpectMatcherState,
  received: unknown,
  options: TouchOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  return matchRule(this, received, "touch", options);
}

/**
 * The design rule matchers for `expect.extend`. Each holds a page, a
 * locator, or locators to one rule, and a failure names the principle,
 * each offending element by a short CSS path, and what was measured. A
 * scope with nothing to measure fails.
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
 * - `toBeClickable()`: nothing covers a control where a pointer lands.
 * - `toHoldBoxAcrossStates({ states })`: hover, focus and press move
 *   no box (Chromium).
 * - `toWorkOnTouch({ max })`: no control shows only on hover (Chromium).
 * - `toUseTokens({ colors, fontSizes, lineHeights, fontWeights,
 *   fromRoot })`: every color and type value is a token.
 * - `toFollowSpacingScale({ scale })`: padding, margin and gap are on
 *   the scale.
 * - `toGroupByProximity({ items, ratio })`: groups sit at least
 *   `ratio` times as far apart as their items (default twice).
 * - `toHaveTargetSize({ min })`: targets are 24 px, or spaced as WCAG
 *   2.5.8 allows.
 * - `toHaveReadableText({ minPx, maxLineChars })`: no tiny text, no
 *   long lines.
 * - `toHaveNoStrayScroll({ maxPx })`: no scroller scrolls a few pixels.
 * - `toHaveSharpImages()`: no image upscaled, stretched or oversized.
 * - `toShowFocus({ max })`: each Tab stop shows focus at 3:1, uncovered.
 * - `toHoldStill({ ms })`: nothing moves once the page settled.
 * - `toFollowReadingOrder({ max })`: Tab goes top to bottom, then
 *   along each row.
 * - `toRespectReducedMotion()`: nothing animates while reduced
 *   motion is requested.
 */
export const ruleMatchers: {
  readonly toBeAligned: typeof toBeAligned;
  readonly toKeepPitch: typeof toKeepPitch;
  readonly toFitText: typeof toFitText;
  readonly toHaveNoNestedBorders: typeof toHaveNoNestedBorders;
  readonly toHaveNoPageOverflow: typeof toHaveNoPageOverflow;
  readonly toHaveSingleRing: typeof toHaveSingleRing;
  readonly toBeClickable: typeof toBeClickable;
  readonly toHoldBoxAcrossStates: typeof toHoldBoxAcrossStates;
  readonly toUseTokens: typeof toUseTokens;
  readonly toFollowSpacingScale: typeof toFollowSpacingScale;
  readonly toGroupByProximity: typeof toGroupByProximity;
  readonly toHaveTargetSize: typeof toHaveTargetSize;
  readonly toHaveReadableText: typeof toHaveReadableText;
  readonly toHaveNoStrayScroll: typeof toHaveNoStrayScroll;
  readonly toHaveSharpImages: typeof toHaveSharpImages;
  readonly toShowFocus: typeof toShowFocus;
  readonly toHoldStill: typeof toHoldStill;
  readonly toFollowReadingOrder: typeof toFollowReadingOrder;
  readonly toRespectReducedMotion: typeof toRespectReducedMotion;
  readonly toWorkOnTouch: typeof toWorkOnTouch;
} = {
  toBeAligned,
  toKeepPitch,
  toFitText,
  toHaveNoNestedBorders,
  toHaveNoPageOverflow,
  toHaveSingleRing,
  toBeClickable,
  toHoldBoxAcrossStates,
  toUseTokens,
  toFollowSpacingScale,
  toGroupByProximity,
  toHaveTargetSize,
  toHaveReadableText,
  toHaveNoStrayScroll,
  toHaveSharpImages,
  toShowFocus,
  toHoldStill,
  toFollowReadingOrder,
  toRespectReducedMotion,
  toWorkOnTouch,
};
