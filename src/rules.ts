// Design rules a page holds from the start, not only against its last
// accepted layout: shared edges, one row pitch, text that fits, no box
// drawn inside a box on the same layer, no sideways scroll, and one
// focus ring. Each rule ties to a design or accessibility principle,
// and a failure names it with the element and the numbers. Each check
// is one evaluate; cut-off text is then hovered, since a title set on
// hover or a tooltip in a portal only shows the full text then.

import {
  type AxeSweepOptions,
  contrastRatio,
  runAxeSweep,
  selectorPart,
} from "./a11y.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import { count, cssColor, type Failure, failureMessage } from "./message.ts";
import {
  type AnyRuleOptions,
  type Box,
  isStepped,
  measureRules,
  type RuleBox,
  type RuleDialog,
  type RuleEdge,
  type RuleLook,
  type RuleMark,
  type RuleName,
  type RuleProblem,
  ruleRank,
  type RuleRequest,
  type RuleResult,
  type RuleStep,
  type RuleTokens,
  type SteppedRule,
  unreadKey,
} from "./rules-page.ts";
import { readRequests, settlePage, urlPattern } from "./settle.ts";

export type { RuleEdge, RuleName } from "./rules-page.ts";

/** The principle a rule enforces, which its failure names. */
export interface RulePrinciple {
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
 * Every rule by its name, the one `toHold`, a sweep, the CLI and a
 * finding use, with the principle, source and cost a failure
 * ends with.
 */
export const RULES: Readonly<Record<RuleName, RulePrinciple>> = {
  aligned: {
    name: "Alignment",
    principle: "Gestalt continuity",
    source: "Gestalt law of good continuation (Wertheimer, 1923)",
    why: "edges that line up read as one group; one a pixel off reads as a mistake",
  },
  pitch: {
    name: "Rhythm",
    principle: "Gestalt similarity",
    source: "Gestalt law of similarity (Wertheimer, 1923)",
    why: "rows at one pitch read as one list; a row off it reads as something else",
  },
  fits: {
    name: "Legibility",
    principle: "WCAG 1.4.4, 1.3.1",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/resize-text, https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships",
    why: "text cut off or spilling out can't be read, and cut text needs its full value in reach",
  },
  borders: {
    name: "Common region",
    principle: "Gestalt",
    source: "Gestalt law of common region (Palmer, 1992)",
    why: "a box groups what it holds; a box in a box on one layer groups nothing new",
  },
  overflow: {
    name: "Reflow",
    principle: "WCAG 1.4.10",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/reflow",
    why: "content reflows to the window, down to 320 px wide, without a sideways scroll",
  },
  ring: {
    name: "Focus visible",
    principle: "WCAG 2.4.7",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/focus-visible",
    why: "one ring says where focus or the selection is; two say nothing",
  },
  clickable: {
    name: "Operability",
    principle: "WCAG 2.5.8, Fitts's law",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum, Fitts's law (Fitts, 1954)",
    why: "a click lands on what covers a control, not on the control it shows",
  },
  states: {
    name: "Stability",
    principle: "nothing moves under the user",
    source: "https://web.dev/articles/cls",
    why: "a box that moves on hover, focus or press moves what the pointer aims at",
  },
  tokens: {
    name: "Consistency",
    principle: "Nielsen #4",
    source:
      "https://www.nngroup.com/articles/consistency-and-standards/ (Nielsen, 1994)",
    why: "a value off the tokens is a one-off that drifts from every other screen",
  },
  spacing: {
    name: "Rhythm",
    principle: "spacing scale",
    source: "a modular spacing scale, as design systems set one in 4 px steps",
    why: "space on one scale repeats; a step off it reads as a mistake",
  },
  proximity: {
    name: "Proximity",
    principle: "Gestalt proximity",
    source: "Gestalt law of proximity (Wertheimer, 1923)",
    why: "what sits close reads as one group, so groups need more space between them than inside",
  },
  target: {
    name: "Target size",
    principle: "WCAG 2.5.8, Fitts's law",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum, Fitts's law (Fitts, 1954)",
    why: "a small target beside another is slow to hit, and a miss lands on its neighbor",
  },
  readable: {
    name: "Legibility",
    principle: "WCAG 1.4.8",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation",
    why: "small text strains the eye, and a long line loses the reader at each return",
  },
  scroll: {
    name: "Clarity",
    principle: "no accidental affordances",
    source: "signifiers (Norman, The Design of Everyday Things, 2013)",
    why: "a scrollbar that scrolls a few pixels promises content that isn't there",
  },
  images: {
    name: "Fidelity",
    principle: "an image at its own pixels",
    source: "https://web.dev/articles/serve-responsive-images",
    why: "an upscaled image blurs, a stretched one distorts, and an oversized one costs bytes nobody sees",
  },
  focus: {
    name: "Focus visible",
    principle: "WCAG 2.4.7, 1.4.11, 2.4.11",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/focus-visible, https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast, https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum",
    why: "a keyboard user finds focus only by its change, and only where nothing covers it",
  },
  still: {
    name: "Stability",
    principle: "nothing moves at rest",
    source: "https://web.dev/articles/cls",
    why: "content that keeps moving once shown loses the reader's place, or takes the wrong click",
  },
  shift: {
    name: "Stability",
    principle: "CLS, WCAG 3.2",
    source:
      "https://web.dev/articles/cls, https://www.w3.org/WAI/WCAG22/Understanding/predictable",
    why: "content that jumps as the page loads or after an action moves what the reader was about to read or click",
  },
  order: {
    name: "Meaningful sequence",
    principle: "WCAG 2.4.3, 1.3.2",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/focus-order, https://www.w3.org/WAI/WCAG22/Understanding/meaningful-sequence",
    why: "Tab that jumps around the screen loses a keyboard user",
  },
  motion: {
    name: "Reduced motion",
    principle: "WCAG 2.3.3",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions",
    why: "animation the user asked to reduce still moves what they cannot stop",
  },
  contrast: {
    name: "Contrast",
    principle: "WCAG 1.4.3",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum",
    why: "text too close to its background is hard to read, and unreadable with low vision",
  },
  tabular: {
    name: "Legibility",
    principle: "tabular figures",
    source:
      "The Elements of Typographic Style (Bringhurst, 1992), https://practicaltypography.com/alternate-figures.html",
    why: "digits of one width line up by place value down a column, and a number that changes in place keeps its width",
  },
  icons: {
    name: "Alignment",
    principle: "Gestalt proximity",
    source: "Gestalt law of proximity (Wertheimer, 1923)",
    why: "an icon on its label's line and middle reads as part of it; one a few pixels off looks broken",
  },
  breaks: {
    name: "Legibility",
    principle: "word shape",
    source: "The Elements of Typographic Style (Bringhurst, 1992)",
    why: "a code or a word split over two lines reads as two, and can't be compared at a glance",
  },
  collide: {
    name: "Legibility",
    principle: "WCAG 1.4.12",
    source: "https://www.w3.org/WAI/WCAG22/Understanding/text-spacing",
    why: "text drawn over other text leaves both hard to read",
  },
  nearly: {
    name: "Alignment",
    principle: "Gestalt continuity",
    source: "Gestalt law of good continuation (Wertheimer, 1923)",
    why: "an edge or a gap a few pixels off its neighbors reads as a mistake, not a choice",
  },
  feedback: {
    name: "Feedback",
    principle: "response time limits, WCAG 4.1.3",
    source:
      "Response Times: The 3 Important Limits (Nielsen, 1993), https://www.nngroup.com/articles/response-times-3-important-limits/, https://www.w3.org/WAI/WCAG22/Understanding/status-messages",
    why: "past a tenth of a second a wait stops feeling instant, and a page that shows nothing looks broken",
  },
  dialog: {
    name: "Operability",
    principle: "keyboard and focus management in modal dialogs",
    source:
      "WAI-ARIA Authoring Practices, Dialog (Modal) Pattern, https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/, https://www.w3.org/WAI/WCAG22/Understanding/focus-order, https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap",
    why: "a dialog that loses focus, lets Tab out, or won't close from the keyboard strands a keyboard user",
  },
  axe: {
    name: "Accessible to everyone",
    principle: "WCAG 2",
    source: "axe-core, through statius",
    why: "a page a person can't operate excludes them",
  },
  touch: {
    name: "Operability",
    principle: "WCAG 1.4.13",
    source:
      "https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus",
    why: "a control that only shows on hover hides from touch and keyboard users",
  },
};

/** What every rule reads, settable once per suite with `configure`. */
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
// `toHold`, `audit` and `sweepRules` read the same.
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
 * the last one, and options passed with a rule win over both.
 */
export function configure(defaults: RuleDefaults): void {
  suite.defaults = resolve(BUILT_IN, defaults);
}

/** A state the `states` rule forces on an element. */
export type RuleState =
  "hover" | "focus" | "active" | "focus-visible" | "focus-within";

/** Options for the `states` rule. */
export interface StatesOptions extends RuleDefaults {
  /** The states to force, one at a time. Default hover, focus, active. */
  readonly states?: readonly RuleState[];
}

/** Options for the `tokens` rule; a kind left out isn't checked. */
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

/** Options for the `spacing` rule. */
export interface SpacingOptions extends RuleDefaults {
  /**
   * The steps padding, margin and gap may take, in CSS px.
   * Default 0, 2, 4, 8, 12, 16, 24, 32, 40, 48, 64, 80, 96.
   */
  readonly scale?: readonly number[];
}

/** Options for the `proximity` rule. */
export interface ProximityOptions extends RuleDefaults {
  /** The items in each group. Default its children. */
  readonly items?: string;
  /**
   * How many times wider the gap between groups must be than the
   * widest gap inside either. Default 2.
   */
  readonly ratio?: number;
}

/** Options for the `target` rule. */
export interface TargetSizeOptions extends RuleDefaults {
  /** The least width and height, in CSS px. Default 24. */
  readonly min?: number;
}

/** Options for the `readable` rule. */
export interface ReadableOptions extends RuleDefaults {
  /** The smallest text, in CSS px. Default 12. */
  readonly minPx?: number;
  /** The longest line of prose, in characters; 0 is off. Default 80. */
  readonly maxLineChars?: number;
}

/** Options for the `scroll` rule. */
export interface StrayScrollOptions extends RuleDefaults {
  /** The most a stray scroll moves, in CSS px. Default 4. */
  readonly maxPx?: number;
}

/** Options for the `contrast` rule. */
export interface ContrastOptions extends RuleDefaults {
  /**
   * The ratio all text must reach. Default WCAG AA: 4.5, or 3 for
   * large text (24px, or 18.66px bold).
   */
  readonly minRatio?: number;
}

/** Options for the `tabular` rule. */
export interface TabularOptions extends RuleDefaults {
  /**
   * More elements whose numbers line up or change in place, as a
   * selector or several, beside the table cells whose text is a
   * number, timers, `<output>` and number statuses it holds already.
   */
  readonly include?: string | readonly string[];
}

/** Options for the `axe` rule: the sweep's, and the defaults. */
export interface AxeOptions extends RuleDefaults, AxeSweepOptions {}

/** Options for the `touch` rule. */
export interface TouchOptions extends RuleDefaults {
  /**
   * The most hidden controls to probe with a forced hover. Default
   * every one.
   */
  readonly max?: number;
}

/** Options for the `focus` and `order` rules. */
export interface TabOptions extends RuleDefaults {
  /** The most focus stops to Tab through. Default every one. */
  readonly max?: number;
}

/** Options for the `still` rule. */
export interface HoldStillOptions extends RuleDefaults {
  /** How long the page must hold still, in ms. Default 300. */
  readonly ms?: number;
}

/** Options for the `shift` rule. */
export interface ShiftOptions extends RuleDefaults {
  /**
   * The most layout shift the largest session window may score, as
   * Core Web Vitals counts it. Default 0.1, its "good" threshold.
   */
  readonly maxShift?: number;
}

/** Options for the `feedback` rule. */
export interface FeedbackOptions extends RuleDefaults {
  /**
   * How soon, in ms, the page must show it is busy once a request
   * starts; a request that ends sooner needs nothing shown. Default
   * 100, the limit for a response to feel instant.
   */
  readonly within?: number;
  /**
   * The requests to hold, as a URL glob or several, as `/api/*`; one
   * that starts with `/` matches the path on any origin. Default every
   * fetch and XMLHttpRequest.
   */
  readonly include?: string | readonly string[];
}

/** Options for the `dialog` rule. */
export interface DialogOptions extends RuleDefaults {
  /**
   * How the dialog closes: `"Escape"`, pressed with focus inside it,
   * or a selector for the control to click, as `.bx--modal-close`,
   * looked for inside the dialog first. Default `"Escape"`.
   */
  readonly close?: string;
  /**
   * Whether the page behind must not scroll while the dialog is open,
   * tried with a wheel over the page outside it. Default `false`.
   */
  readonly scrollLock?: boolean;
  /**
   * How long, in ms, each wait lasts: for the dialog to show, for focus
   * to move into it, for it to close, and for focus to come back.
   * Default 1,000.
   */
  readonly timeoutMs?: number;
}

/** Options for the `aligned` rule. */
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

/** Options for the `pitch` rule. */
export interface PitchOptions extends RuleDefaults {
  /** The grid the pitch is a multiple of, in CSS px. Default 4. */
  readonly grid?: number;
  /** Rows to leave out, such as a group header. */
  readonly skip?: string;
}

/** Options for the `overflow` rule. */
export interface PageOverflowOptions extends RuleDefaults {
  /** A page taller than the window fails too. Default `false`. */
  readonly vertical?: boolean;
}

/** Options for the `ring` rule. */
export interface SingleRingOptions extends RuleDefaults {
  /** Child components whose rings the scope doesn't own. */
  readonly skip?: string;
}

/**
 * Each rule's options by its name. Every rule also reads the defaults,
 * which each options interface extends.
 */
export interface RuleOptionsByName {
  readonly aligned: AlignedOptions;
  readonly pitch: PitchOptions;
  readonly fits: RuleDefaults;
  readonly borders: RuleDefaults;
  readonly overflow: PageOverflowOptions;
  readonly ring: SingleRingOptions;
  readonly clickable: RuleDefaults;
  readonly states: StatesOptions;
  readonly tokens: TokensOptions;
  readonly spacing: SpacingOptions;
  readonly proximity: ProximityOptions;
  readonly target: TargetSizeOptions;
  readonly readable: ReadableOptions;
  readonly scroll: StrayScrollOptions;
  readonly images: RuleDefaults;
  readonly focus: TabOptions;
  readonly still: HoldStillOptions;
  readonly shift: ShiftOptions;
  readonly order: TabOptions;
  readonly motion: RuleDefaults;
  readonly touch: TouchOptions;
  readonly contrast: ContrastOptions;
  readonly tabular: TabularOptions;
  readonly icons: RuleDefaults;
  readonly breaks: RuleDefaults;
  readonly collide: RuleDefaults;
  readonly nearly: RuleDefaults;
  readonly feedback: FeedbackOptions;
  readonly dialog: DialogOptions;
  readonly axe: AxeOptions;
}

/**
 * The options rule `R` reads: `RuleOptions<"target">` takes `min` and
 * the defaults. A key the rule doesn't read fails when it runs.
 */
export type RuleOptions<R extends RuleName = RuleName> = RuleOptionsByName[R];

type AnyOptions = AnyRuleOptions;

/** One problem a rule found; `kind` and `path` stay put across runs. */
export interface RuleFinding {
  /** The rule that found it. */
  readonly rule: RuleName;
  /** What went wrong, in the rule's words: `out of order`, `faint focus`. */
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
  /** A string runs as a script, as axe-core is loaded. */
  evaluate<R, A>(fn: ((arg: A) => R) | string, arg?: A): Promise<Awaited<R>>;
  waitForFunction<R, A>(
    fn: (arg: A) => R,
    arg: A,
    options?: { readonly timeout?: number; readonly polling?: number },
  ): Promise<unknown>;
  viewportSize(): { readonly width: number; readonly height: number } | null;
  readonly mouse: {
    move(x: number, y: number): Promise<void>;
    /** The `dialog` rule clicks the control its `close` names. */
    click?(x: number, y: number): Promise<void>;
    /** The `dialog` rule's `scrollLock` wheels the page behind it. */
    wheel?(deltaX: number, deltaY: number): Promise<void>;
  };
  /** The `focus` and `order` rules press Tab. */
  readonly keyboard?: { press(key: string): Promise<void> };
  /** The `states` rule forces states through DevTools. */
  context?(): {
    newCDPSession(page: RulesPage): Promise<RulesCdpSession>;
  };
}

/** The slice of a DevTools session the `states` rule uses. */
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

// invariant: Core Web Vitals' "good" layout shift, the `shift` rule's
// default most.
const GOOD_SHIFT = 0.1;

// invariant: the response time that still feels instant (Nielsen,
// 1993), the `feedback` rule's default `within`.
const INSTANT_MS = 100;

// The `dialog` rule's default `timeoutMs`, for each of its waits, since
// a dialog's open and close transitions run a few hundred ms at most.
const DIALOG_TIMEOUT_MS = 1000;

// The `dialog` rule's wheel, in CSS px: more than a page's tolerance,
// so an unlocked page moves past it.
const WHEEL_PX = 200;

// A cap on the wait for requests in flight, so a long poll or a
// stream can't hold `feedback` open; one still running then is held as
// it stands.
const FEEDBACK_TIMEOUT_MS = 10_000;

// Tokens cross into the page as CSS values, since only the page can
// compute them: a bare number is px for a font size and a ratio for a
// line height, as CSS reads one.
function tokensOf(options: AnyOptions): RuleTokens {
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
  options: AnyOptions,
  settings: ResolvedDefaults,
): RuleRequest {
  const unread = unreadKey(rule, options);
  if (unread !== undefined) throw new Error(`plautus: ${unread}`);
  // The page treats a ratio of 0 or less as unset, so a bad one would
  // pass as the default instead of failing where it was written.
  if (options.ratio !== undefined && !(options.ratio > 0))
    throw new Error(
      `plautus: ${rule}: ratio is how many times wider the gap between groups must be, so it is above 0, not ${options.ratio}`,
    );
  if (
    options.maxShift !== undefined &&
    !(Number.isFinite(options.maxShift) && options.maxShift >= 0)
  )
    throw new Error(
      `plautus: ${rule}: maxShift is a layout shift score, 0 or more, not ${options.maxShift}`,
    );
  if (
    options.within !== undefined &&
    !(Number.isFinite(options.within) && options.within >= 0)
  )
    throw new Error(
      `plautus: ${rule}: within is how soon in ms the page shows it is busy, 0 or more, not ${options.within}`,
    );
  if (
    options.timeoutMs !== undefined &&
    !(Number.isFinite(options.timeoutMs) && options.timeoutMs > 0)
  )
    throw new Error(
      `plautus: ${rule}: timeoutMs is how long in ms each wait lasts, above 0, not ${options.timeoutMs}`,
    );
  if (
    options.close !== undefined &&
    (typeof options.close !== "string" || options.close.trim() === "")
  )
    throw new Error(
      `plautus: ${rule}: close is "Escape" or a selector for the control that closes the dialog, not ${JSON.stringify(options.close)}`,
    );
  if (
    rule === "feedback" &&
    options.include !== undefined &&
    [options.include].flat().some((glob) => glob === "")
  )
    throw new Error(
      `plautus: ${rule}: include takes URL globs, as /api/*, and one is empty`,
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
    ...(options.minRatio === undefined ? {} : { minRatio: options.minRatio }),
    ...(rule === "tabular" && options.include !== undefined
      ? { include: [options.include].flat().join(", ") }
      : {}),
    ...(rule === "shift" ? { maxShift: options.maxShift ?? GOOD_SHIFT } : {}),
    ...(options.close === undefined || options.close === "Escape"
      ? {}
      : { close: options.close }),
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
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
  /** `shift`'s score. */
  readonly score?: number;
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
  readonly options: AnyOptions;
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

// Runs in the page, so it is self-contained.
function markedInShadow(
  tree: Document | ShadowRoot,
  selector: string,
): Element | null {
  for (const { shadowRoot } of tree.querySelectorAll("*")) {
    const hit =
      shadowRoot &&
      (shadowRoot.querySelector(selector) ??
        markedInShadow(shadowRoot, selector));
    if (hit) return hit;
  }
  return null;
}

// DevTools' node for a marked element, or undefined when it's gone or
// in a frame. `DOM.querySelector` stops at a shadow root, so the page
// looks inside the open ones for a mark it didn't find.
async function markedNode(
  session: RulesCdpSession,
  root: unknown,
  id: number,
): Promise<number | undefined> {
  const selector = `[data-plautus-mark="${id}"]`;
  const nodeOf = (found: unknown): number | undefined => {
    const nodeId = field(found, "nodeId");
    return typeof nodeId === "number" && nodeId !== 0 ? nodeId : undefined;
  };
  const light = nodeOf(
    await session.send("DOM.querySelector", { nodeId: root, selector }),
  );
  if (light !== undefined) return light;
  const evaluated = await session.send("Runtime.evaluate", {
    expression: `(${markedInShadow.toString()})(document, ${JSON.stringify(selector)})`,
  });
  const objectId = field(field(evaluated, "result"), "objectId");
  if (typeof objectId !== "string") return undefined;
  return nodeOf(await session.send("DOM.requestNode", { objectId }));
}

// Forces each state on each element through DevTools'
// `CSS.forcePseudoState`, which only Chromium has, and compares the
// element's box and its siblings' to their boxes at rest.
async function holdStates(steps: Steps): Promise<RuleResult> {
  const { page, request: req } = steps;
  const states = steps.options.states ?? ["hover", "focus", "active"];
  if (!page.context)
    throw new Error(
      "plautus: the states rule forces states through the page's DevTools session, and this page has no context()",
    );
  const session = await page.context().newCDPSession(page);
  const { marks = [] } = await stepOf(steps, "mark");
  const problems: RuleProblem[] = [];
  let checked = 0;
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const doc = await session.send("DOM.getDocument", { depth: 0 });
    const root = field(field(doc, "root"), "nodeId");
    for (const mark of marks) {
      const nodeId = await markedNode(session, root, mark.id);
      if (nodeId === undefined) continue;
      checked++;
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
  return { checked, problems, summary: "elements", hover: [] };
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
      "plautus: the touch rule forces hover through the page's DevTools session, and this page has no context()",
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
      const known = await markedNode(session, root, id);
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
    // DevTools runs a session's commands in order, so many are sent
    // together rather than waiting out a round trip each.
    const whileHovered = async <T>(
      ids: readonly number[],
      read: () => Promise<T>,
    ): Promise<T> => {
      const nodes = (await mapLimit(ids, CDP_IN_FLIGHT, nodeIdOf)).filter(
        (nodeId) => nodeId !== undefined,
      );
      const force = (classes: string[]) =>
        mapLimit(nodes, CDP_IN_FLIGHT, (nodeId) =>
          session.send("CSS.forcePseudoState", {
            nodeId,
            forcedPseudoClasses: classes,
          }),
        );
      try {
        await force(["hover"]);
        return await read();
      } finally {
        await force([]).catch(() => undefined);
      }
    };
    const controls = marks.filter((mark) => mark.ancestors !== undefined);
    const hidden = controls.filter((mark) => !mark.shown);
    const chainOf = (mark: RuleMark): number[] => [
      mark.id,
      ...(mark.ancestors ?? []),
    ];
    // Most hidden controls show on no hover at all, so every chain is
    // hovered at once first, and only a control that then shows is
    // probed on its own.
    const revealed =
      hidden.length === 0
        ? new Set<string>()
        : await whileHovered(
            [...new Set(hidden.flatMap(chainOf))],
            async () => {
              const { boxes = [] } = await stepOf(steps, "shown");
              return new Set(boxes.map((box) => box.key));
            },
          );
    for (const mark of hidden) {
      if (!revealed.has(String(mark.id))) continue;
      const hoverShown = await whileHovered(chainOf(mark), () =>
        shownAfter(mark.id, "shown"),
      );
      if (!hoverShown) continue;
      if (await shownAfter(mark.id, "focusShown")) continue;
      problems.push({
        kind: "hover-only control",
        path: mark.path,
        message: `${mark.path} shows only on hover, so touch and keyboard users get no control until something is hovered`,
      });
    }
    return {
      checked: controls.length,
      problems,
      summary: "controls",
      hover: [],
      past,
    };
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

const ms = (n: number): string => `${count(Math.round(n))} ms`;

// Waits out the requests `watch`'s tracker saw since the last hold, then
// holds each that ran at least `within` ms to the page having shown it
// was busy by `within` ms after it started. Timed in the page, from
// the tracker's own timestamps, so a slow evaluate can't move them.
async function holdFeedback(steps: Steps): Promise<RuleResult> {
  const within = steps.options.within ?? INSTANT_MS;
  const include = [steps.options.include ?? []].flat().map(urlPattern);
  const read = await readRequests(steps.page, FEEDBACK_TIMEOUT_MS);
  if (read === null)
    throw new Error(
      "plautus: feedback holds the requests watch(page) tracks; call it before the first goto, or sweep with slow, offline or fail=<glob>",
    );
  const held = read.requests.filter(
    (request) =>
      include.length === 0 ||
      include.some((pattern) => pattern.test(request.url)),
  );
  const problems: RuleProblem[] = [];
  for (const request of held) {
    const ran = (request.end ?? read.now) - request.start;
    if (ran < within) continue;
    const path = URL.canParse(request.url)
      ? new URL(request.url).pathname
      : request.url;
    const took =
      request.end === null
        ? `still running after ${ms(ran)}`
        : `ran ${ms(ran)}`;
    // The path leads, since every finding's message starts with what
    // it names, and a report prints it once.
    const name = `${path}: ${request.method}`;
    if (request.busy === null)
      problems.push({
        kind: "no busy state",
        path,
        message: `${name} ${took}, and nothing showed the page was busy`,
      });
    else if (request.busy - request.start > within)
      problems.push({
        kind: "late busy state",
        path,
        message: `${name} ${took}, and busy showed after ${ms(request.busy - request.start)}, past ${ms(within)}`,
      });
  }
  return { checked: held.length, problems, summary: "requests", hover: [] };
}

// Opens the dialog from its trigger, focused and pressed with Enter as
// a keyboard user opens it, and walks the round trip the
// WAI-ARIA modal dialog pattern sets: focus moves in, Tab and
// Shift+Tab stay in, the page behind is out of reach (and, with
// `scrollLock`, holds still), `close` closes it, and focus comes back
// to the trigger. Each check that ran counts, so a pass says how many.
async function holdDialog(steps: Steps): Promise<RuleResult> {
  const { page, options } = steps;
  const keyboard = page.keyboard;
  if (!keyboard)
    throw new Error(
      "plautus: dialog presses Tab and Escape, and needs the page's keyboard, page.keyboard",
    );
  const close = options.close ?? "Escape";
  if (close !== "Escape" && !page.mouse.click)
    throw new Error(
      `plautus: dialog clicks ${close} to close it, and needs page.mouse.click`,
    );
  if (options.scrollLock === true && !page.mouse.wheel)
    throw new Error(
      "plautus: dialog's scrollLock wheels the page behind it, and needs page.mouse.wheel",
    );
  const timeoutMs = options.timeoutMs ?? DIALOG_TIMEOUT_MS;
  // Each page-side wait is capped by the page's clock, which a test may
  // hold, so the node caps it too.
  const waitedRead = async (
    work: Promise<RuleResult>,
    step: string,
  ): Promise<RuleDialog> => {
    const result = await waited<RuleResult | null>(
      work,
      timeoutMs * 2 + 1000,
      null,
    );
    if (!result?.dialog)
      throw new Error(
        `plautus: dialog's ${step} wait didn't end in ${ms(timeoutMs * 2 + 1000)}; a clock that holds the page's time stalls it`,
      );
    return result.dialog;
  };
  const read = async (step: RuleStep): Promise<RuleDialog> => {
    const { dialog } = await stepOf(steps, step);
    if (!dialog) throw new Error(`plautus: dialog's ${step} step read nothing`);
    return dialog;
  };
  const problems: RuleProblem[] = [];
  const done = (checked: number): RuleResult => ({
    checked,
    problems,
    summary: "dialog checks",
    hover: [],
  });
  const { marks = [], checked: found } = await stepOf(steps, "mark");
  try {
    const trigger = marks[0];
    if (found !== 1 || trigger === undefined)
      throw new Error(
        `plautus: dialog opens from one trigger, and the locator matched ${plural(found, "element")}`,
      );
    const at = trigger.path;
    // WebKit tabs only to fields, so the key is the one that brings
    // focus back to the trigger, as the `focus` rule finds it.
    const key = (await tabKey(steps, keyboard, 0)) ?? "Tab";
    // Enter rather than a click, since WebKit on macOS doesn't focus
    // a clicked button, so a page that gives focus back to whatever
    // had it would get the page itself there and the trigger elsewhere.
    await stepOf(steps, "focus", 0);
    if (!(await read("within")).onTrigger) {
      problems.push({
        kind: "no dialog",
        path: at,
        message: `${at}: takes no focus, so a keyboard can't open the dialog`,
      });
      return done(1);
    }
    await keyboard.press("Enter");
    const opened = await waitedRead(stepOf(steps, "opened"), "opened");
    let checked = 1;
    if (opened.path === "") {
      problems.push({
        kind: "no dialog",
        path: at,
        message: `${at}: Enter on it showed no role="dialog", role="alertdialog" or open <dialog> within ${ms(timeoutMs)}`,
      });
      return done(checked);
    }
    const dialog = opened.path;
    checked++;
    if (!opened.inside)
      problems.push({
        kind: "focus not moved",
        path: dialog,
        message: `${dialog}: opened, and focus stayed on ${opened.focus ?? "the page itself"}, outside it, for ${ms(timeoutMs)}`,
      });
    // A keyboard user starts where focus landed, else on the first stop.
    const start = opened.start >= 0 ? opened.start : opened.stops > 0 ? 1 : -1;
    if (start >= 0) {
      checked++;
      const presses = opened.stops + 1;
      for (const name of ["Tab", "Shift+Tab"]) {
        await stepOf(steps, "focus", start);
        const press = key.replace("Tab", name);
        const out = await tabOut(presses, async () => {
          await keyboard.press(press);
          return read("within");
        });
        if (out)
          problems.push({
            kind: "focus escapes",
            path: dialog,
            message: `${dialog}: ${name} ${out.n} of ${presses} took focus out of it, to ${out.to}`,
          });
      }
    }
    const behind = await read("behind");
    checked++;
    const reachable = behind.reachable;
    if (reachable.length > 0)
      problems.push({
        kind: "background reachable",
        path: dialog,
        message: `${dialog}: open, and ${count(reachable.length)} of ${plural(behind.behind, "control")} behind it ${reachable.length === 1 ? "is" : "are"} neither inert, aria-hidden, nor under a modal <dialog>: ${reachable.slice(0, 3).join(", ")}${reachable.length > 3 ? `, and ${count(reachable.length - 3)} more` : ""}`,
      });
    if (options.scrollLock === true) {
      checked++;
      const scroll = behind.scroll;
      if (scroll !== null && page.mouse.wheel) {
        await page.mouse.move(scroll.x, scroll.y);
        await page.mouse.wheel(0, scroll.dy * WHEEL_PX);
        const after = await waitedRead(
          page.locator(":root").evaluateAll(measureRules, {
            ...steps.request,
            step: "scrolled",
            scrolledFrom: { top: scroll.top, left: scroll.left },
          }),
          "scrolled",
        );
        if (after.moved > steps.request.tolerance)
          problems.push({
            kind: "scroll not locked",
            path: dialog,
            message: `${dialog}: open, and a wheel over the page behind it scrolled the page ${px(after.moved)}`,
          });
      }
    }
    checked++;
    if (close === "Escape") {
      if (start >= 0 && !(await read("within")).inside)
        await stepOf(steps, "focus", start);
      await keyboard.press("Escape");
    } else {
      // Focused first, which scrolls it into view for the click.
      if (opened.close >= 0) await stepOf(steps, "focus", opened.close);
      const { boxes = [] } =
        opened.close >= 0
          ? await stepOf(steps, "rects", opened.close)
          : { boxes: [] };
      const self = boxes.find((box) => box.key === "self");
      if (!self) {
        problems.push({
          kind: "not closed",
          path: dialog,
          message: `${dialog}: nothing matching ${close} showed to click, so it stays open`,
        });
        return done(checked);
      }
      await page.mouse.click?.(
        (self.box.left + self.box.right) / 2,
        (self.box.top + self.box.bottom) / 2,
      );
    }
    const closed = await waitedRead(stepOf(steps, "closed"), "closed");
    if (closed.shown) {
      problems.push({
        kind: "not closed",
        path: dialog,
        message: `${dialog}: still open ${ms(timeoutMs)} after ${close === "Escape" ? "Escape" : `a click on ${close}`}`,
      });
      return done(checked);
    }
    checked++;
    if (closed.triggerShown && !closed.onTrigger)
      problems.push({
        kind: "focus not returned",
        path: at,
        message: `${at}: the dialog closed, and focus went to ${closed.focus ?? "the page itself"}, not back to it`,
      });
    else if (!closed.triggerShown && closed.focus === null)
      problems.push({
        kind: "focus not returned",
        path: at,
        message: `${at}: gone once the dialog closed, and focus fell to the page itself, not to an element on it`,
      });
    return done(checked);
  } finally {
    await stepOf(steps, "clear");
  }
}

// Presses until focus lands on an element outside the dialog, at most
// `presses` times. Focus on the page itself has gone to the browser's
// own controls, as a native modal <dialog> lets it, and comes back.
async function tabOut(
  presses: number,
  press: () => Promise<RuleDialog>,
): Promise<{ readonly n: number; readonly to: string } | null> {
  for (let n = 1; n <= presses; n++) {
    const now = await press();
    if (!now.inside && now.focus !== null) return { n, to: now.focus };
  }
  return null;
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
    case "feedback":
      return holdFeedback(steps);
    case "dialog":
      return holdDialog(steps);
    case "axe":
      return sweepAxe(steps);
  }
}

// One finding per node, keyed by the violation and the node's target,
// so a new node with an old violation is a new finding.
async function sweepAxe(steps: Steps): Promise<RuleResult> {
  const { options } = steps;
  const report = await runAxeSweep(steps.page, {
    ...(options.tags === undefined ? {} : { tags: options.tags }),
    ...(options.runOnly === undefined ? {} : { runOnly: options.runOnly }),
    ...(options.include === undefined ? {} : { include: options.include }),
    ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
    ...(options.disableRules === undefined
      ? {}
      : { disableRules: options.disableRules }),
    ...(options.allowMissing === undefined
      ? {}
      : { allowMissing: options.allowMissing }),
  });
  const problems = report.violations.flatMap((violation) =>
    violation.nodes.map((node): RuleProblem => {
      const at = node.target.map(selectorPart).join(" ") || "page";
      return {
        kind: violation.id,
        path: at,
        message: `${at}: ${violation.help} (${violation.id}, ${violation.impact ?? "unrated"})${violation.helpUrl ? ` ${violation.helpUrl}` : ""}`,
      };
    }),
  );
  return {
    checked: report.passes.length + report.violations.length,
    problems,
    summary: report.missing ? "axe rules, axe-core not installed" : "axe rules",
    hover: [],
  };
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
  options: AnyOptions,
): Promise<Collected> {
  if (rule === "axe" && !(isPage(scope) && !isLocator(scope)))
    throw new Error(
      "plautus: axe runs on a page; scope it with include instead",
    );
  // The dialog is what one trigger opens, so the scope is that trigger.
  if (rule === "dialog" && !isLocator(scope))
    throw new Error(
      isPage(scope)
        ? "plautus: dialog opens from its trigger; hold the trigger's locator, not the page"
        : "plautus: dialog opens from one trigger; hold one locator, not several",
    );
  // A request belongs to the page, and so does what shows it busy.
  if (rule === "feedback" && !(isPage(scope) && !isLocator(scope)))
    throw new Error(
      "plautus: feedback holds the page's requests; hold the page, and pick requests with include",
    );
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
    ...(result.score === undefined ? {} : { score: result.score }),
  };
}

/** One rule and the options it is held to. */
export type RuleJob = {
  readonly [R in RuleName]: {
    readonly rule: R;
    readonly options?: RuleOptions<R>;
  };
}[RuleName];

/** A rule by its name, or with the options it is held to. */
export type RuleSpec = RuleName | RuleJob;

/**
 * The rules `toHold`, `audit` and `hold` take: one rule and its
 * options, `("aligned", { edge: "top" })`, or a list of
 * rules, `(["fits", { rule: "target", options: { min: 44 } }])`.
 */
export type RuleArgs =
  | {
      readonly [R in RuleName]: [rule: R, options?: RuleOptions<R>];
    }[RuleName]
  | [rules: readonly RuleSpec[]];

interface Job {
  readonly rule: RuleName;
  readonly options: AnyOptions;
}

function isRuleName(value: unknown): value is RuleName {
  return typeof value === "string" && Object.hasOwn(RULES, value);
}

// The arguments come from JavaScript and agents too, so a rule name
// the compiler would have caught is checked here, with the list.
function jobsOf(args: RuleArgs): Job[] {
  const [rules, options] = args;
  const specs: readonly unknown[] =
    typeof rules === "string" ? [{ rule: rules, options }] : rules;
  if (specs.length === 0) throw new Error("plautus: no rules to hold");
  return specs.map((spec) => {
    const job: unknown = typeof spec === "string" ? { rule: spec } : spec;
    const rule: unknown = isRecord(job) ? job.rule : job;
    if (!isRuleName(rule)) {
      throw new Error(
        `plautus: no rule named ${JSON.stringify(rule)}; the rules are ${Object.keys(RULES).join(", ")}`,
      );
    }
    const given: unknown = isRecord(job) ? job.options : undefined;
    return { rule, options: isRecord(given) ? given : {} };
  });
}

// Each job's outcome, in job order, and every finding. Resting rules
// share one walk, so several cost one measurement; a rule listed twice
// and the stepped rules run alone, after.
async function collectMany(
  scope: RuleScope,
  jobs: readonly Job[],
): Promise<{ outcomes: Collected[]; findings: RuleFinding[] }> {
  const outcomes = new Map<number, Collected>();
  const findings: RuleFinding[] = [];
  // A layout shift scores the viewport, not an element, so `shift`
  // holds a page; it runs first, since the hovers, Tab presses and
  // forced states of the rest move things it would count.
  for (const [index, job] of jobs.entries()) {
    if (job.rule !== "shift") continue;
    if (!(isPage(scope) && !isLocator(scope)))
      throw new Error(
        "plautus: shift scores the whole page's layout shift; hold the page",
      );
    const outcome = await collect(scope, job.rule, job.options);
    outcomes.set(index, outcome);
    findings.push(...outcome.findings);
  }
  const named = new Set<RuleName>();
  const batch: number[] = [];
  for (const [index, job] of jobs.entries()) {
    if (isStepped(job.rule) || job.rule === "shift" || named.has(job.rule))
      continue;
    named.add(job.rule);
    batch.push(index);
  }
  if (batch.length > 1) {
    const resting = batch.map((index) => jobs[index]).filter(isJob);
    const locator = toLocator(scope);
    const settings = resting.map((job) => resolve(suite.defaults, job.options));
    const requests = resting.map((job, at) =>
      request(job.rule, job.options, settings[at] ?? suite.defaults),
    );
    const [first] = requests;
    if (first === undefined) throw new Error("plautus: empty batch");
    const result: RuleResult = await locator.evaluateAll(measureRules, {
      ...first,
      jobs: requests,
    });
    const problems: RuleProblem[] = [...result.problems];
    if (result.hover.length > 0) {
      const settingsByRule = new Map(
        resting.map((job, at) => [job.rule, settings[at] ?? suite.defaults]),
      );
      await appendHoverProblemsByRule(
        pageOf(scope, locator),
        result.hover,
        first.rule,
        (rule) => settingsByRule.get(rule) ?? suite.defaults,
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
    for (const [at, index] of batch.entries()) {
      const job = resting[at];
      const own = result.outcomes?.[at];
      if (job === undefined || own === undefined) continue;
      outcomes.set(index, {
        ...own,
        findings: findings.filter((finding) => finding.rule === job.rule),
      });
    }
  }
  const rest = [...jobs.entries()].toSorted(
    ([, a], [, b]) => ruleRank(a.rule) - ruleRank(b.rule),
  );
  for (const [index, job] of rest) {
    if (outcomes.has(index)) continue;
    const outcome = await collect(scope, job.rule, job.options);
    outcomes.set(index, outcome);
    findings.push(...outcome.findings);
  }
  return {
    outcomes: jobs.map(
      (_, index) =>
        outcomes.get(index) ?? {
          checked: 0,
          summary: "",
          findings: [],
          past: 0,
        },
    ),
    findings,
  };
}

function isJob(job: Job | undefined): job is Job {
  return job !== undefined;
}

/**
 * Runs rules on a scope and returns every finding instead of failing,
 * so a sweep, a script or an agent reads them all at once. Takes what
 * `toHold` takes; a scope with nothing to check returns none. Resting
 * rules share one walk of the page.
 *
 * ```ts
 * const findings = await audit(page, ["fits", "overflow", "clickable"]);
 * ```
 */
export async function audit(
  scope: RuleScope,
  ...args: RuleArgs
): Promise<RuleFinding[]> {
  return (await collectMany(scope, jobsOf(args))).findings;
}

/**
 * A rule's principle as the line every failure ends with,
 * `Alignment (Gestalt continuity)`, for a report built from
 * `audit`'s findings.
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
  options: AnyOptions,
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
    case "shift":
      return `Layout shift ${outcome.score ?? 0} past ${options.maxShift ?? GOOD_SHIFT}`;
    case "order":
      return `${count(n)} of ${plural(checked, "focus stop")} out of reading order`;
    case "motion":
      return `${count(n)} of ${plural(checked, "element")} animate under reduced motion`;
    case "contrast":
      return `${count(n)} of ${plural(checked, "text element")} too low in contrast`;
    case "tabular":
      return `${count(n)} of ${plural(checked, "number")} without tabular figures`;
    case "icons":
      return `${count(n)} of ${plural(checked, "icon")} off its label`;
    case "breaks":
      return `${count(paths(findings))} of ${plural(checked, "text")} broken in two`;
    case "collide":
      return `${plural(n, "text")} drawn over another`;
    case "nearly":
      return `${plural(n, "near miss", "near misses")} in ${plural(checked, "row or column", "rows and columns")}`;
    case "feedback":
      return `${count(n)} of ${plural(checked, "request")} showed no busy state within ${options.within ?? INSTANT_MS} ms`;
    case "dialog":
      return of((f) => f.kind === "no dialog") > 0
        ? "No dialog opened"
        : `${count(n)} of ${plural(checked, "dialog check")} failed`;
    case "axe": {
      const rules = new Set(findings.map((f) => f.kind)).size;
      return `${plural(n, "node")} ${n === 1 ? "breaks" : "break"} ${plural(rules, "axe rule")}`;
    }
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
  // A page that never shifted has no entry to count, and holds.
  shift: 0,
  order: 2,
  motion: 1,
  touch: 1,
  contrast: 1,
  tabular: 1,
  icons: 1,
  breaks: 1,
  collide: 1,
  nearly: 1,
  // A page that sent nothing had nothing to show busy for, and holds.
  feedback: 0,
  dialog: 1,
  // A sweep without axe-core, allowed by allowMissing, checks nothing
  // and passes; one that ran checks at least a rule.
  axe: 0,
};

function ruleFailure(
  rule: RuleName,
  outcome: Collected,
  options: AnyOptions,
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

// Several rules print one block each under one hint, failing rules
// only, so a failure reads as a single rule's would.
function compose(hint: string, failures: readonly Failure[]): string {
  return failures
    .map((failure, at) =>
      at === 0
        ? failureMessage(hint, failure)
        : failureMessage("", failure).replace(/^\n/, ""),
    )
    .join("\n\n");
}

interface Held {
  readonly pass: boolean;
  readonly findings: readonly RuleFinding[];
  readonly failures: readonly Failure[];
}

async function holdJobs(scope: RuleScope, jobs: readonly Job[]): Promise<Held> {
  const { outcomes, findings } = await collectMany(scope, jobs);
  const results = jobs.map((job, at) =>
    ruleFailure(
      job.rule,
      outcomes[at] ?? { checked: 0, summary: "", findings: [], past: 0 },
      job.options,
    ),
  );
  const pass = results.every((result) => result.pass);
  return {
    pass,
    findings,
    failures: results
      .filter((result) => pass || !result.pass)
      .map((result) => result.failure),
  };
}

const callOf = (args: RuleArgs): string => {
  const [rules, options] = args;
  if (typeof rules !== "string") return "rules";
  return options === undefined
    ? JSON.stringify(rules)
    : `${JSON.stringify(rules)}, options`;
};

/**
 * Holds a scope to rules and throws when one breaks, with the message
 * `toHold` prints, for a script or an agent outside `expect`. Takes
 * what `toHold` takes.
 *
 * ```ts
 * await hold(page.locator(".toolbar"), "aligned", { edge: "top" });
 * ```
 */
export async function hold(scope: RuleScope, ...args: RuleArgs): Promise<void> {
  const held = await holdJobs(scope, jobsOf(args));
  if (!held.pass)
    throw new Error(compose(`hold(scope, ${callOf(args)})`, held.failures));
}

function toHold(
  this: ExpectMatcherState,
  received: unknown,
  ...args: RuleArgs
): MatcherReturnType | Promise<MatcherReturnType> {
  const name = "toHold";
  const hint = this.utils.matcherHint(name, "received", callOf(args), {
    isNot: this.isNot,
  });
  // `.not` turns a pass into a failure, so this reports one there.
  const fail = (failure: Failure): MatcherReturnType => ({
    pass: this.isNot,
    name,
    actual: received,
    message: () => failureMessage(hint, failure),
  });
  if (!isScope(received)) {
    return fail({
      verdict: `${name} measures a page, a locator, or locators`,
      footer: "pass the page, or the locator for what to hold",
    });
  }
  let jobs: Job[];
  try {
    jobs = jobsOf(args);
  } catch (error) {
    return fail({
      verdict: "Couldn't read the rules",
      body: [
        `  ${String(error instanceof Error ? error.message : error).replace(/^plautus: /, "")}`,
      ],
    });
  }
  const [only] = jobs;
  return holdJobs(received, jobs).then(
    (held): MatcherReturnType => ({
      pass: held.pass,
      name,
      actual: held.findings,
      message: () => compose(hint, held.failures),
    }),
    (error: unknown): MatcherReturnType => {
      const reason = error instanceof Error ? error.message : String(error);
      return fail({
        verdict:
          jobs.length === 1 && only !== undefined
            ? `Couldn't measure ${RULES[only.rule].name.toLowerCase()}`
            : "Couldn't measure the rules",
        body: [`  ${reason.replace(/^plautus: /, "")}`],
      });
    },
  );
}

/**
 * `toHold`, for `expect.extend(ruleMatchers)` where the rules are all
 * a suite needs; the root's `matchers` includes it. A scope with
 * nothing to measure fails.
 */
export const ruleMatchers: {
  /**
   * Holds a page, a locator, or locators to one rule or several, and
   * fails naming each broken rule's principle, each offending element
   * by a short CSS path, and what was measured. Options passed with a
   * rule win over `configure`'s.
   *
   * ```ts
   * await expect(page).toHold(["fits", "clickable", "target"]);
   * const links = page.locator("nav a");
   * await expect(links).toHold("aligned", { edge: "baseline" });
   * ```
   */
  readonly toHold: typeof toHold;
} = { toHold };
