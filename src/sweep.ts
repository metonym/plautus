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
  resolveBaseline,
  settleBaseline,
  shownPath,
  writeFileAtomic,
} from "./baseline.ts";
import { processEnv } from "./env.ts";
import { PlautusError } from "./errors.ts";
import { count, failureMessage } from "./message.ts";
import { defaultsOf, isRuleJob, ruleRank, unreadKey } from "./rules-page.ts";
import {
  audit,
  principleLine,
  type RuleDefaults,
  type RuleName,
  type RuleOptions,
  RULES,
  type RulesCdpSession,
  type RulesPage,
} from "./rules.ts";
import {
  settlePage,
  type TrackerPage,
  trackRequests,
  urlPattern,
} from "./settle.ts";
import { didYouMean } from "./suggest.ts";

/** The slice of a page a sweep drives. */
export interface SweepPage extends RulesPage {
  setViewportSize(size: {
    readonly width: number;
    readonly height: number;
  }): Promise<void>;
  emulateMedia(options: {
    readonly media?: "screen" | "print" | null;
    readonly colorScheme?: "light" | "dark" | "no-preference" | null;
    readonly forcedColors?: "active" | "none" | null;
    readonly reducedMotion?: "reduce" | "no-preference" | null;
  }): Promise<void>;
  /** The `slow` and `fail=<glob>` settings route requests through it. */
  route?(url: RegExp, handler: (route: SweepRoute) => unknown): Promise<void>;
  /** Takes a route `slow` or `fail=<glob>` set back off. */
  unroute?(
    url: RegExp,
    handler?: (route: SweepRoute) => unknown,
  ): Promise<void>;
  /** The network settings track requests through it, for `feedback`. */
  addInitScript?(script: string): Promise<void>;
  /** The `offline` setting takes the browser offline through it. */
  context?(): {
    newCDPSession(page: RulesPage): Promise<RulesCdpSession>;
    setOffline?(offline: boolean): Promise<void>;
  };
  /** `cases` without `open` reads the page's address through it. */
  url?(): string;
  /** `cases` without `open` loads each case's address through it. */
  goto?(url: string): Promise<unknown>;
}

// The slice of a routed request the network sweep settings answer,
// kept out of the exports since only SweepPage names it.
interface SweepRoute {
  continue(): Promise<void>;
  fulfill(options: {
    readonly status?: number;
    readonly contentType?: string;
    readonly body?: string;
  }): Promise<void>;
}

/** The page as the sweep found it, which an axis's reset returns to. */
export interface SweepStart {
  /**
   * The viewport size in CSS px before the first variant, or `null`
   * when the page has no fixed viewport.
   */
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

/**
 * A setting by its token, as `plautus check --sweep` takes it: a width
 * in px (`"320"`), a viewport size (`"1280x400"`, for a short
 * screen), `zoom` (twice the root font size) or `zoom=1.5`,
 * `pseudo` (longer accented text), `cjk` (full-width Chinese, Japanese
 * and Korean characters, which break between any two), `emoji` (an
 * emoji added to each text), `bidi` (a right-to-left run with digits
 * in each text), `spacing` (WCAG 1.4.12), `forced`,
 * `dark`, `light`, `rtl`, `ltr`, `calm` (reduced motion), `nofonts`
 * (the fallback fonts, as when web fonts fail to load), `scrollbars`
 * (classic 15 px scrollbars), `print` (print media), `coarse` (a touch
 * screen's coarse pointer and no hover, Chromium only), `slow` (every
 * request answers 2 s late, as a slow mobile network does), `offline`
 * (the browser offline once the page opened), `fail=<glob>` (requests
 * whose URL matches answer 500, as `fail=/api/*`), or `default`, the
 * page as it is. A string of several, space-separated,
 * sets each: `"1280 forced"`.
 */
export type SweepToken =
  | (typeof SWEEP_TOKENS)[number]
  | `${number}`
  | `${number}x${number}`
  | `zoom=${number}`
  | `fail=${string}`;

/** A container's width, as a container query or a resizable pane sees it. */
export interface SweepContainer {
  /** The elements to size, all of them. */
  readonly container: string;
  /** Their width in px, at least and at most. */
  readonly width: number;
}

/** One axis of a variant: a token, a width in px, a container, or an axis. */
export type SweepSetting =
  | SweepToken
  | (string & Record<never, never>)
  | number
  | SweepContainer
  | SweepAxis;

/** One combination of axis settings the sweep checks the page under. */
export interface SweepVariant {
  /** Its settings: `"1280 forced"`, `[1280, "forced"]`, or one setting. */
  readonly axes: SweepSetting | readonly SweepSetting[];
  /** The name findings carry. Default: the axes' names joined by `-`. */
  readonly name?: string;
  /**
   * The rules to run here, the sweep's `rules` or not. Default: those
   * this variant can change.
   */
  readonly rules?: readonly RuleName[];
}

/**
 * A rule a sweep runs, on the page or on what a selector matches, with
 * that rule's own options: `{ rule: "target", options: { min: 44 } }`.
 */
export type SweepRule = {
  readonly [R in RuleName]: {
    readonly rule: R;
    /**
     * What to check, one group per match. Default the page, and for
     * `ring` each composite widget (listbox, grid, tablist, menu…).
     */
    readonly scope?: string;
    readonly options?: RuleOptions<R>;
  };
}[RuleName];

/**
 * The findings left out of the sweep and its baseline, with the
 * reason. Each field set narrows it; a string must equal the
 * finding's, and a `RegExp` must match somewhere in it, as
 * `/edit-in-place__text-input/` matches the input wherever it sits.
 */
export interface SweepIgnore {
  /**
   * Leaves out what this case found, by name (`kind=primary,size=sm`)
   * or pattern, as `/size=lg/`.
   */
  readonly case?: string | RegExp;
  /**
   * Leaves out what this variant found, by name (`320`, `dark rtl`)
   * or pattern.
   */
  readonly variant?: string | RegExp;
  /** Leaves out what this rule found. */
  readonly rule?: RuleName;
  /** Leaves out findings of this kind (`faint focus`), or a pattern's. */
  readonly kind?: string | RegExp;
  /** Leaves out findings at this CSS path, or any path a pattern matches. */
  readonly path?: string | RegExp;
  /** Why it's left out: it comes and goes, or differs by platform. */
  readonly reason: string;
}

// One value a case sets its query param to, kept out of the exports
// since SweepCases spells it.
type SweepCaseValue = string | number | boolean;

/**
 * The query params a sweep's cases vary, each with its values in
 * order: `{ kind: ["primary", "secondary"], size: ["sm", "lg"] }`.
 */
export type SweepCases = Readonly<Record<string, readonly SweepCaseValue[]>>;

/**
 * One case of `cases`: each param set to one of its values,
 * as `{ kind: "primary", size: "sm" }`.
 */
export type SweepCase<C extends SweepCases = SweepCases> = {
  readonly [K in keyof C]: C[K][number];
};

/** Options for `sweep`, whose hooks get the page it was given. */
export interface SweepOptions<
  P extends SweepPage = SweepPage,
  C extends SweepCases = SweepCases,
>
  extends BaselineOptions, RuleDefaults {
  /**
   * The baseline's name, one per page: `checkout`. Default: the
   * running test's describe titles and its own, lowercase, each run of
   * other characters a `-`, as `checkout-pays`. Outside a test, or
   * for a second unnamed sweep in one test, the sweep throws before it
   * starts, asking for one.
   */
  readonly name?: string;
  /**
   * Default `overflow`, `borders`, `fits`, `ring`, `clickable`, `target`,
   * `readable`, `scroll`, `images` and `motion`.
   */
  readonly rules?: readonly (RuleName | SweepRule)[];
  /**
   * The variants, in order: `[320, "1280 forced", "dark rtl"]`. A
   * setting alone is a variant of one axis; `{ axes, name, rules }`
   * names one or picks its rules. Default one variant: the page as it
   * is, `"default"`.
   */
  readonly variants?: readonly (SweepSetting | SweepVariant)[];
  /**
   * Query params to check the page under, every combination of their
   * values, each case under every variant: `{ kind: ["primary",
   * "secondary"], size: ["sm", "lg"] }` is 4 cases, the first
   * `kind=primary,size=sm`, the last `kind=secondary,size=lg`. `open`
   * gets each case; without `open`, each case's params are set on the
   * page's URL, beside the ones it has, and the page loaded. Each
   * finding is named by its case first, so one baseline holds them
   * all. At most 256 cases. Default none: the page as it is.
   */
  readonly cases?: C;
  /**
   * Loads the page again after a variant's `before-open` axes, so a
   * component that measures itself on mount sees the variant; with
   * `cases`, it gets the case to open, as `{ kind: "primary", size:
   * "sm" }`. Default none: the page stays loaded and is only resized
   * and restyled, and each case is opened at its URL.
   */
  readonly open?: (page: P, params: SweepCase<C>) => Promise<unknown>;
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
  /**
   * The case that found it, as `kind=primary,size=sm`, when the sweep
   * has `cases`; a sweep without them leaves it out.
   */
  readonly case?: string;
  /** The name of the variant that found it. */
  readonly variant: string;
  /** The rule that found it. */
  readonly rule: RuleName;
  /** What went wrong, in the rule's words: `out of order`, `faint focus`. */
  readonly kind: string;
  /** A short CSS path to the element, or `page`. */
  readonly path: string;
  /** What was measured, naming the element and the numbers. */
  readonly message: string;
}

/** What a sweep that held found. */
export interface SweepReport {
  /**
   * The baseline's name, as `SweepOptions.name` gave it or the running
   * test's title made it.
   */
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
  "clickable",
  "target",
  "readable",
  "scroll",
  "images",
  "motion",
];

// What a change in the window's or a box's width can change: anything
// laid out, since a media or container query may restyle it.
const LAYOUT_RULES: readonly RuleName[] = [
  "overflow",
  "borders",
  "fits",
  "aligned",
  "pitch",
  "clickable",
  "target",
  "readable",
  "scroll",
  "images",
  "spacing",
  "tokens",
];

// What longer or wider text can change, so a text axis reruns only
// these: how it fits and wraps, what it pushes past an edge or under
// another element, and the targets it widens.
const TEXT_RULES: readonly RuleName[] = [
  "overflow",
  "borders",
  "fits",
  "aligned",
  "pitch",
  "clickable",
  "target",
  "readable",
  "scroll",
];

// Across a whole page one ring per widget is expected, so the ring
// rule counts each composite widget on its own.
const RING_GROUPS =
  "[role=listbox], [role=grid], [role=treegrid], [role=tree], [role=tablist], [role=menu], [role=menubar], [role=radiogroup]";

// The viewport width axis, at `height` (default: the height the page
// had, else 720). It can change overflow, nested edges, text fit,
// alignment and pitch.
function sweepWidth(
  width: number,
  options: { readonly height?: number } = {},
): SweepAxis {
  return {
    axis: "width",
    name:
      options.height === undefined
        ? String(width)
        : `${width}x${options.height}`,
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

// Forced colors, as Windows high contrast themes paint. They repaint
// transparent outlines and borders, which can nest edges or add rings;
// text and page width don't change.
function sweepForcedColors(): SweepAxis {
  return {
    axis: "forced-colors",
    name: "forced",
    rules: ["borders", "ring", "tokens"],
    apply: (page) => page.emulateMedia({ forcedColors: "active" }),
    reset: (page) => page.emulateMedia({ forcedColors: null }),
  };
}

// A color scheme. A theme changes backgrounds and edge colors, so
// nested edges and rings; it moves no box.
function sweepColorScheme(scheme: "light" | "dark"): SweepAxis {
  return {
    axis: "color-scheme",
    name: scheme,
    rules: ["borders", "ring", "tokens", "images"],
    apply: (page) => page.emulateMedia({ colorScheme: scheme }),
    reset: (page) => page.emulateMedia({ colorScheme: null }),
  };
}

// Reduced motion only, since animations a stylesheet gates on the
// setting stop and the ones it doesn't gate are what the motion
// rule names.
function sweepReducedMotion(): SweepAxis {
  return {
    axis: "reduced-motion",
    name: "calm",
    rules: ["motion"],
    apply: (page) => page.emulateMedia({ reducedMotion: "reduce" }),
    reset: (page) => page.emulateMedia({ reducedMotion: null }),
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

// The document's direction, set on the root element once the page is
// open. It flips inline edges, so it can change overflow, text fit,
// nested edges and alignment.
function sweepDir(dir: "ltr" | "rtl"): SweepAxis {
  return {
    axis: "dir",
    name: dir,
    rules: ["overflow", "fits", "borders", "aligned", "clickable", "scroll"],
    when: "after-open",
    apply: async (page) => {
      await page.evaluate(setDir, dir);
    },
    reset: async (page) => {
      await page.evaluate(restoreDir, undefined);
    },
  };
}

// The text stresses, one to a variant, since each rewrites the same
// text nodes: `pseudo` accents and pads, `cjk` draws full-width
// characters, `emoji` adds an emoji, and `bidi` mixes in a
// right-to-left run.
type TextStress = "pseudo" | "cjk" | "emoji" | "bidi";

// Page side: every text node's text, and each placeholder and button
// label, rewritten as `mode` stresses it. Code, form values and text
// with no letter in it, such as a number, keep theirs. The originals
// stay on the window, so a reset puts each back; the same seed
// rewrites the same way on every run.
function rewriteText([mode, expand, seed]: readonly [
  TextStress,
  number,
  number,
]): void {
  const key = Symbol.for("plautus.pseudo-locale");
  if (Reflect.get(window, key) !== undefined) return;
  const kept: { node: Node; attr: string | null; value: string }[] = [];
  Reflect.set(window, key, kept);
  Reflect.set(window, Symbol.for("plautus.text-stress"), mode);
  let state = seed >>> 0 || 1;
  const next = (n: number): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % n;
  };
  const plain = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const accented = [..."áƀçðéƒĝĥíĵķĺɱñóþǫŕšţúṽŵẋýžÅƁÇÐÉƑĜĤÎĴĶĻṀÑÖÞǪŔŠŢÛṼŴẊÝŽ"];
  const pad = "ŀőŕéɱ ïþšûɱ ðőŀőŕ šîţ áɱéţ ";
  // Words from a settings screen in Chinese, Japanese and Korean, so
  // the page meets each script's fonts and line breaks.
  const wide = [
    ..."保存更改设置账户搜索发送取消确认変更を保存設定検索送信取り消す변경사항저장설정계정검색보내기취소",
  ];
  const ascii = ".,!?:;()";
  const fullWidth = "。、！？：；（）";
  // A ZWJ sequence and a flag in turn, so any two texts hold both;
  // escaped, since a joiner doesn't show.
  const emoji = [
    "\u{1F469}\u200D\u{1F4BB}", // woman technologist
    "\u{1F1EF}\u{1F1F5}", // flag: Japan
    "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}", // family
    "\u{1F1E7}\u{1F1F7}", // flag: Brazil
    "\u{1F3F3}\uFE0F\u200D\u{1F308}", // rainbow flag
    "\u{1F1F0}\u{1F1F7}", // flag: South Korea
    "\u{1F9D1}\u{1F3FD}\u200D\u{1F680}", // astronaut, medium skin
    "\u{1F1EE}\u{1F1F3}", // flag: India
  ];
  let turn = seed >>> 0;
  // Hebrew and Arabic in turn (save, changes, account, settings), so
  // both scripts' shaping and reordering show.
  const rtl = [
    "שמירה",
    "حفظ",
    "שינויים",
    "التغييرات",
    "חשבון",
    "الحساب",
    "הגדרות",
    "الإعدادات",
  ];
  const rewrite = (core: string): string => {
    switch (mode) {
      case "pseudo": {
        const start = next(pad.length);
        let extra = "";
        for (let i = 0; i < Math.ceil(core.length * expand); i++)
          extra += pad[(start + i) % pad.length] ?? "";
        const letters = [...core]
          .map((c) => accented[plain.indexOf(c)] ?? c)
          .join("");
        return `[${letters}${extra}]`;
      }
      case "cjk": {
        // One character a letter, and none for a space, which CJK
        // text doesn't set between words.
        const start = next(wide.length);
        let at = 0;
        let out = "";
        for (const c of core) {
          if (c === " ") continue;
          if (/\p{L}/u.test(c)) out += wide[(start + at++) % wide.length] ?? c;
          else out += fullWidth[ascii.indexOf(c)] ?? c;
        }
        return out;
      }
      case "emoji":
        return `${core} ${emoji[turn++ % emoji.length] ?? ""}`;
      case "bidi": {
        const run = `${rtl[next(rtl.length)] ?? ""} (${10 + next(990)}) ${rtl[next(rtl.length)] ?? ""}`;
        const space = core.indexOf(" ");
        return space === -1
          ? `${core} ${run}`
          : `${core.slice(0, space)} ${run}${core.slice(space)}`;
      }
    }
  };
  const convert = (text: string): string => {
    const core = text.trim();
    if (!/\p{L}/u.test(core)) return text;
    const lead = text.slice(0, text.indexOf(core));
    const trail = text.slice(lead.length + core.length);
    return `${lead}${rewrite(core)}${trail}`;
  };
  const skip =
    "script, style, noscript, template, textarea, code, pre, kbd, samp";
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement || node.parentElement.closest(skip)) continue;
    const text = node.textContent ?? "";
    const changed = convert(text);
    if (changed === text) continue;
    kept.push({ node, attr: null, value: text });
    node.textContent = changed;
  }
  const labels =
    "[placeholder], input[type=button][value], input[type=submit][value], input[type=reset][value]";
  for (const el of document.body.querySelectorAll(labels)) {
    const attr = el.hasAttribute("placeholder") ? "placeholder" : "value";
    const value = el.getAttribute(attr) ?? "";
    kept.push({ node: el, attr, value });
    el.setAttribute(attr, convert(value));
  }
}

// Page side: puts back the text a stress rewrote, unless it is
// `keep`'s, so a variant that stresses text another way starts from
// the page's own.
function restoreText(keep: TextStress | null): void {
  const key = Symbol.for("plautus.pseudo-locale");
  const mode = Symbol.for("plautus.text-stress");
  const kept: unknown = Reflect.get(window, key);
  if (!Array.isArray(kept)) return;
  if (keep !== null && Reflect.get(window, mode) === keep) return;
  for (const entry of kept.toReversed()) {
    const node: unknown = Reflect.get(Object(entry), "node");
    const attr: unknown = Reflect.get(Object(entry), "attr");
    const value = String(Reflect.get(Object(entry), "value"));
    if (node instanceof Element && typeof attr === "string")
      node.setAttribute(attr, value);
    else if (node instanceof Text) node.textContent = value;
  }
  Reflect.deleteProperty(window, key);
  Reflect.deleteProperty(window, mode);
}

// One axis for every stress, since two rewrite the same text and
// can't combine; seeded, so each run rewrites alike and a
// baseline holds.
function sweepText(
  mode: TextStress,
  options: { readonly expand?: number; readonly seed?: number } = {},
): SweepAxis {
  const args = [mode, options.expand ?? 0.4, options.seed ?? 1] as const;
  return {
    axis: "locale",
    name: mode,
    rules: TEXT_RULES,
    when: "after-open",
    apply: async (page) => {
      await page.evaluate(restoreText, mode);
      await page.evaluate(rewriteText, args);
    },
    reset: async (page) => {
      await page.evaluate(restoreText, null);
    },
  };
}

// Padded and bracketed, because a translation runs longer and the
// brackets show where it is cut.
export function sweepPseudoLocale(
  options: { readonly expand?: number; readonly seed?: number } = {},
): SweepAxis {
  return sweepText("pseudo", options);
}

// Page side: WCAG 1.4.12's spacing, in one style sheet the reset takes
// out again. `!important` wins over the page's own rules, since a user
// style sheet would too.
function addTextSpacing(css: string): void {
  if (document.querySelector("style[data-plautus-text-spacing]")) return;
  const sheet = document.createElement("style");
  sheet.setAttribute("data-plautus-text-spacing", "");
  sheet.textContent = css;
  (document.head ?? document.documentElement).append(sheet);
}

function removeTextSpacing(): void {
  document.querySelector("style[data-plautus-text-spacing]")?.remove();
}

const TEXT_SPACING =
  "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }";

// WCAG 1.4.12 text spacing: line height 1.5 times the font size,
// paragraph spacing 2 times, letter spacing 0.12 times and word
// spacing 0.16 times, which content must take without loss. It can
// change what longer text changes.
function sweepTextSpacing(): SweepAxis {
  return {
    axis: "text-spacing",
    name: "spacing",
    rules: TEXT_RULES,
    when: "after-open",
    apply: async (page) => {
      await page.evaluate(addTextSpacing, TEXT_SPACING);
    },
    reset: async (page) => {
      await page.evaluate(removeTextSpacing, undefined);
    },
  };
}

// Page side: an element's `style` attribute set over, with the one it
// had kept on the window, null when it had none, so a reset leaves no
// empty attribute behind.
function setStyle([selector, css, key]: readonly [
  string,
  string,
  string,
]): number {
  const id = Symbol.for(key);
  if (Reflect.get(window, id) !== undefined) return 0;
  const els = [...document.querySelectorAll(selector)].filter(
    (el) => el instanceof HTMLElement || el instanceof SVGElement,
  );
  Reflect.set(
    window,
    id,
    els.map((el) => ({ el, style: el.getAttribute("style") })),
  );
  for (const el of els)
    el.setAttribute("style", `${el.getAttribute("style") ?? ""}; ${css}`);
  return els.length;
}

function restoreStyle(key: string): void {
  const id = Symbol.for(key);
  const kept: unknown = Reflect.get(window, id);
  if (!Array.isArray(kept)) return;
  for (const entry of kept) {
    const el: unknown = Reflect.get(Object(entry), "el");
    const before: unknown = Reflect.get(Object(entry), "style");
    if (!(el instanceof Element)) continue;
    if (typeof before === "string") el.setAttribute("style", before);
    else el.removeAttribute("style");
  }
  Reflect.deleteProperty(window, id);
}

function rootFontSize(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

// WCAG 1.4.4 resize text: the root font size times `factor` (default
// 2), so text sized in `rem` or `em` grows as a reader's setting makes
// it. It can change what longer text changes.
function sweepTextZoom(factor = 2): SweepAxis {
  const key = "plautus.text-zoom";
  return {
    axis: "text-zoom",
    name: `zoom-${factor * 100}`,
    rules: TEXT_RULES,
    when: "after-open",
    apply: async (page) => {
      const size = await page.evaluate(rootFontSize, undefined);
      await page.evaluate(setStyle, [
        ":root",
        `font-size: ${size * factor}px !important`,
        key,
      ] as const);
    },
    reset: async (page) => {
      await page.evaluate(restoreStyle, key);
    },
  };
}

// Pinned at least and at most `px`, because a container query or a
// resizable pane reads the element's own width, not the window's.
export function sweepContainer(selector: string, px: number): SweepAxis {
  const key = `plautus.container ${selector}`;
  return {
    axis: `container ${selector}`,
    name: `container-${px}`,
    rules: LAYOUT_RULES,
    when: "after-open",
    apply: async (page) => {
      const found = await page.evaluate(setStyle, [
        selector,
        `width: ${px}px !important; min-width: ${px}px !important; max-width: ${px}px !important`,
        key,
      ] as const);
      if (found === 0)
        throw new Error(`plautus: sweep found no ${selector} to size`);
    },
    reset: async (page) => {
      await page.evaluate(restoreStyle, key);
    },
  };
}

// Page side: each element whose font stack names a web font gets the
// stack without it, inline and `!important`, so text draws in the
// family the browser falls through to when the font fails to load.
// Only where an element's stack differs from its parent's, since the
// rest inherit it. The `style` attributes it replaced stay on the
// window, as `setStyle` keeps them, so `restoreStyle` puts them back.
function dropWebFonts(key: string): number {
  const id = Symbol.for(key);
  if (Reflect.get(window, id) !== undefined) return 0;
  const kept: { el: Element; style: string | null }[] = [];
  Reflect.set(window, id, kept);
  const unquote = (name: string): string =>
    name
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2")
      .toLowerCase();
  const web = new Set<string>();
  for (const face of document.fonts) web.add(unquote(face.family));
  if (web.size === 0) return 0;
  const families = (stack: string): string[] =>
    stack.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^,]+/g) ?? [];
  const els: Element[] = [];
  const walk = (root: Document | ShadowRoot): void => {
    for (const el of root.querySelectorAll("*")) {
      els.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const stacks = new Map(
    els.map((el) => [el, getComputedStyle(el).fontFamily]),
  );
  for (const el of els) {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
    const stack = stacks.get(el) ?? "";
    const host =
      el.parentNode instanceof ShadowRoot ? el.parentNode.host : null;
    const parent = el.assignedSlot ?? el.parentElement ?? host;
    if (parent && stacks.get(parent) === stack) continue;
    const names = families(stack).map((name) => name.trim());
    const left = names.filter((name) => !web.has(unquote(name)));
    if (left.length === names.length) continue;
    kept.push({ el, style: el.getAttribute("style") });
    el.setAttribute(
      "style",
      `${el.getAttribute("style") ?? ""}; font-family: ${left.join(", ") || "initial"} !important`,
    );
  }
  return kept.length;
}

// Web fonts that fail to load, as a blocked font host or a slow
// network leaves them: text draws in the next family of its stack,
// whose metrics differ, so it fits and wraps differently, and its
// digits may differ in width where the web font's didn't. Set on the
// elements rather than by taking out `@font-face` rules, since a
// stylesheet from another origin can't be read, let alone edited.
function sweepNoFonts(): SweepAxis {
  const key = "plautus.nofonts";
  return {
    axis: "fonts",
    name: "nofonts",
    rules: [...TEXT_RULES, "tabular"],
    when: "after-open",
    apply: async (page) => {
      await page.evaluate(dropWebFonts, key);
    },
    reset: async (page) => {
      await page.evaluate(restoreStyle, key);
    },
  };
}

// Page side: classic scrollbars on every box that scrolls, and on the
// window. WebKit draws `::-webkit-scrollbar` as a classic bar once a
// box lays out its scrollbars again, which a moment of `overflow:
// hidden` makes it do. Chromium launched without scrollbars, as
// statius and Playwright launch it, draws none, so a box that scrolls
// on the block axis also keeps a stable gutter, which Chromium sizes
// as the bar. The `style` attributes stay on the window for
// `restoreStyle`.
function addScrollbars([key, css]: readonly [string, string]): number {
  const id = Symbol.for(key);
  if (Reflect.get(window, id) !== undefined) return 0;
  const kept: { el: Element; style: string | null }[] = [];
  Reflect.set(window, id, kept);
  const sheet = document.createElement("style");
  sheet.setAttribute("data-plautus-scrollbars", "");
  sheet.textContent = css;
  (document.head ?? document.documentElement).append(sheet);
  const scrolls = (overflow: string, content: number, box: number): boolean =>
    overflow === "scroll" || (overflow === "auto" && content > box);
  const boxes: { el: Element; gutter: boolean }[] = [
    { el: document.documentElement, gutter: false },
  ];
  const walk = (root: Document | ShadowRoot): void => {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) walk(el.shadowRoot);
      const style = getComputedStyle(el);
      if (el === document.documentElement || style.scrollbarWidth === "none")
        continue;
      const block = scrolls(style.overflowY, el.scrollHeight, el.clientHeight);
      const inline = scrolls(style.overflowX, el.scrollWidth, el.clientWidth);
      if (block || inline) boxes.push({ el, gutter: block });
    }
  };
  walk(document);
  for (const { el, gutter } of boxes) {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
    const style = el.getAttribute("style");
    kept.push({ el, style });
    el.setAttribute("style", `${style ?? ""}; overflow: hidden !important`);
    el.getBoundingClientRect();
    if (gutter)
      el.setAttribute("style", `${style ?? ""}; scrollbar-gutter: stable`);
    else if (style === null) el.removeAttribute("style");
    else el.setAttribute("style", style);
  }
  return kept.length;
}

function removeScrollbars(): void {
  document.querySelector("style[data-plautus-scrollbars]")?.remove();
}

const SCROLLBARS =
  "::-webkit-scrollbar { width: 15px; height: 15px; background: #f1f1f1; } ::-webkit-scrollbar-thumb { background: #c1c1c1; } ::-webkit-scrollbar-corner { background: #dcdcdc; }";

// Classic scrollbars, 15 px and drawn whenever a box scrolls, as
// Windows and Linux draw them, so a layout that assumed overlay
// scrollbars loses 15 px wherever one appears. In Chromium, which
// draws none, only a box that scrolls loses its width; the window
// keeps its own.
function sweepScrollbars(): SweepAxis {
  const key = "plautus.scrollbars";
  return {
    axis: "scrollbars",
    name: "scrollbars",
    rules: LAYOUT_RULES,
    when: "after-open",
    apply: async (page) => {
      await page.evaluate(addScrollbars, [key, SCROLLBARS] as const);
    },
    reset: async (page) => {
      await page.evaluate(restoreStyle, key);
      await page.evaluate(removeScrollbars, undefined);
    },
  };
}

// Print media, as a page prints or saves to PDF. It reruns the layout
// rules, rings, contrast and figures, because a print stylesheet can
// hide, restyle, recolor or set in another font anything at the
// window's width.
function sweepPrint(): SweepAxis {
  return {
    axis: "media",
    name: "print",
    rules: [...LAYOUT_RULES, "ring", "contrast", "tabular"],
    apply: (page) => page.emulateMedia({ media: "print" }),
    reset: (page) => page.emulateMedia({ media: null }),
  };
}

// The DevTools session that turned touch on, kept on the page object,
// since touch outlives a navigation and the page's window doesn't.
const COARSE = Symbol.for("plautus.coarse");

function isCoarse(): boolean {
  return (
    matchMedia("(pointer: coarse)").matches &&
    matchMedia("(hover: none)").matches
  );
}

function isSession(value: unknown): value is RulesCdpSession {
  return (
    typeof Reflect.get(Object(value), "send") === "function" &&
    typeof Reflect.get(Object(value), "detach") === "function"
  );
}

async function touchSession(page: SweepPage): Promise<RulesCdpSession> {
  if (!page.context)
    throw new Error(
      "plautus: the coarse sweep setting turns on touch through the page's DevTools session, and this page has no context()",
    );
  try {
    return await page.context().newCDPSession(page);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `plautus: the coarse sweep setting turns on touch through DevTools, which only Chromium has: ${message}`,
      { cause: error },
    );
  }
}

async function touchOff(page: SweepPage): Promise<void> {
  const session: unknown = Reflect.get(page, COARSE);
  if (!isSession(session)) return;
  Reflect.deleteProperty(page, COARSE);
  try {
    await session.send("Emulation.setTouchEmulationEnabled", {
      enabled: false,
    });
  } finally {
    await session.detach();
  }
}

// A touch-first device: `(pointer: coarse)` and `(hover: none)` match,
// so a stylesheet's touch layout shows, with its larger targets and
// the controls hover would reveal. DevTools' touch emulation sets
// both, and only Chromium's has it; a page already coarse is left as
// it is, and one that still isn't fails rather than pass unchecked.
function sweepCoarse(): SweepAxis {
  return {
    axis: "pointer",
    name: "coarse",
    rules: [...LAYOUT_RULES, "touch"],
    apply: async (page) => {
      if (isSession(Reflect.get(page, COARSE))) return;
      if (await page.evaluate(isCoarse, undefined)) return;
      const session = await touchSession(page);
      Reflect.set(page, COARSE, session);
      await session.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 1,
      });
      if (await page.evaluate(isCoarse, undefined)) return;
      await touchOff(page);
      throw new Error(
        "plautus: the coarse sweep setting turned on touch, and the page still doesn't match (pointer: coarse) and (hover: none)",
      );
    },
    reset: touchOff,
  };
}

// A network setting reruns the layout rules, since a page lays out its
// loading and error states, and `feedback`, since it sets how long the
// page waits.
const NETWORK_RULES: readonly RuleName[] = [...LAYOUT_RULES, "feedback"];

// DevTools' Slow 3G preset adds 2,000 ms to each response, so `slow`
// does too.
const SLOW_MS = 2000;

const EVERY_URL = /.*/;

// The network setting in force, kept on the page object, since a
// route and the offline state outlive a navigation: its token, and
// how to undo it.
const NETWORK = Symbol.for("plautus.network");

interface NetworkState {
  readonly token: string;
  undo(): Promise<void>;
}

function isNetworkState(value: unknown): value is NetworkState {
  return (
    typeof Reflect.get(Object(value), "token") === "string" &&
    typeof Reflect.get(Object(value), "undo") === "function"
  );
}

async function networkOff(page: SweepPage): Promise<void> {
  const state: unknown = Reflect.get(page, NETWORK);
  if (!isNetworkState(state)) return;
  Reflect.deleteProperty(page, NETWORK);
  await state.undo();
}

function canTrack(page: SweepPage): page is SweepPage & TrackerPage {
  return typeof page.addInitScript === "function";
}

// The tracker `feedback` reads, which a network setting installs so a
// sweep holds what the page showed with no setup.
async function trackSweepRequests(page: SweepPage, why: string): Promise<void> {
  if (!canTrack(page))
    throw new Error(
      `plautus: ${why} tracks requests through the page's addInitScript, and this page has none`,
    );
  await trackRequests(page);
}

// Routes the requests `pattern` matches to `handler`, on the page, so
// the route goes with the page and a reset takes it off.
async function routed(
  page: SweepPage,
  token: string,
  pattern: RegExp,
  handler: (route: SweepRoute) => unknown,
): Promise<() => Promise<void>> {
  if (!page.route || !page.unroute)
    throw new Error(
      `plautus: the ${token} sweep setting answers requests through the page's route, and this page has none`,
    );
  await page.route(pattern, handler);
  return async () => {
    await page.unroute?.(pattern, handler);
  };
}

// One network setting: a network axis, so two can't combine. Setting
// one first undoes another a variant before left, since a route or
// the offline state outlives the variant that set it.
function sweepNetwork(
  token: string,
  name: string,
  when: "before-open" | "after-open",
  set: (page: SweepPage) => Promise<() => Promise<void>>,
): SweepAxis {
  return {
    axis: "network",
    name,
    rules: NETWORK_RULES,
    when,
    apply: async (page) => {
      const state: unknown = Reflect.get(page, NETWORK);
      if (isNetworkState(state) && state.token === token) return;
      await networkOff(page);
      await trackSweepRequests(page, `the ${token} sweep setting`);
      const undo = await set(page);
      Reflect.set(page, NETWORK, { token, undo });
    },
    reset: networkOff,
  };
}

// A slow mobile network: every request, the document's too, answers
// `SLOW_MS` late. The wait is the route's, modelling latency, so it
// holds in every engine and nothing in the test sleeps.
function sweepSlow(): SweepAxis {
  return sweepNetwork("slow", "slow", "before-open", (page) =>
    routed(page, "slow", EVERY_URL, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
      await route.continue().catch(() => undefined);
    }),
  );
}

// Offline once the page opened, as a train enters a tunnel: the
// browser's own offline state, so `navigator.onLine` is false, the
// `offline` event fires, and every request fails. Set after the page
// opens, since an offline browser can't open it.
function sweepOffline(): SweepAxis {
  return sweepNetwork("offline", "offline", "after-open", async (page) => {
    const context = page.context?.();
    const setOffline = context?.setOffline?.bind(context);
    if (!setOffline)
      throw new Error(
        "plautus: the offline sweep setting takes the browser offline through the page's context().setOffline, and this page has none",
      );
    await setOffline(true);
    return async () => {
      await setOffline(false);
    };
  });
}

// The glob beside the name, which drops its punctuation, so two globs
// that share a name still count as two settings.
interface FailAxis extends SweepAxis {
  readonly glob: string;
}

// The requests whose URL matches `glob` answer 500 at once, as a
// failing backend does, so the page shows its error state.
function sweepFail(glob: string): FailAxis {
  const token = `fail=${glob}`;
  const slug =
    glob
      .toLowerCase()
      .match(/[a-z\d]+/g)
      ?.join("-") ?? "all";
  const axis = sweepNetwork(token, `fail-${slug}`, "before-open", (page) =>
    routed(page, token, urlPattern(glob), async (route) => {
      await route
        .fulfill({
          status: 500,
          contentType: "application/json",
          body: '{"error":"Internal Server Error"}',
        })
        .catch(() => undefined);
    }),
  );
  return { ...axis, glob };
}

interface Variant {
  readonly name: string;
  readonly axes: readonly SweepAxis[];
  readonly rules: readonly RuleName[] | undefined;
}

// One list, so the type, the parser and its error message can't
// drift apart.
const SWEEP_TOKENS = [
  "default",
  "pseudo",
  "cjk",
  "emoji",
  "bidi",
  "zoom",
  "spacing",
  "forced",
  "dark",
  "light",
  "rtl",
  "ltr",
  "calm",
  "nofonts",
  "scrollbars",
  "print",
  "coarse",
  "slow",
  "offline",
] as const;

// One token's axes: none for `default`, since it is the page as it is.
export function axesOfToken(token: string): SweepAxis[] {
  if (/^\d+$/.test(token)) return [sweepWidth(Number(token))];
  const size = /^(\d+)x(\d+)$/.exec(token);
  if (size) return [sweepWidth(Number(size[1]), { height: Number(size[2]) })];
  const zoom = /^zoom=(\d+(?:\.\d+)?)$/.exec(token);
  if (zoom) return [sweepTextZoom(Number(zoom[1]))];
  if (token === "fail" || token.startsWith("fail=")) {
    const glob = token.slice("fail=".length);
    if (glob === "")
      throw new Error(
        `plautus: fail takes a URL glob after =, as fail=/api/*, not ${JSON.stringify(token)}`,
      );
    return [sweepFail(glob)];
  }
  switch (token) {
    case "default":
      return [];
    case "pseudo":
      return [sweepPseudoLocale()];
    case "cjk":
    case "emoji":
    case "bidi":
      return [sweepText(token)];
    case "zoom":
      return [sweepTextZoom(2)];
    case "spacing":
      return [sweepTextSpacing()];
    case "forced":
      return [sweepForcedColors()];
    case "dark":
      return [sweepColorScheme("dark")];
    case "light":
      return [sweepColorScheme("light")];
    case "rtl":
      return [sweepDir("rtl")];
    case "ltr":
      return [sweepDir("ltr")];
    case "calm":
      return [sweepReducedMotion()];
    case "nofonts":
      return [sweepNoFonts()];
    case "scrollbars":
      return [sweepScrollbars()];
    case "print":
      return [sweepPrint()];
    case "coarse":
      return [sweepCoarse()];
    case "slow":
      return [sweepSlow()];
    case "offline":
      return [sweepOffline()];
    default:
      throw new Error(
        `plautus: a sweep setting is a width in px, a size as <width>x<height>, zoom=<factor>, fail=<glob>, or one of ${SWEEP_TOKENS.join(", ")}, not ${JSON.stringify(token)}${didYouMean(token, [...SWEEP_TOKENS])}`,
      );
  }
}

function axesOf(setting: SweepSetting): SweepAxis[] {
  if (typeof setting === "number") return [sweepWidth(setting)];
  if (typeof setting === "string")
    return setting.split(/\s+/).filter(Boolean).flatMap(axesOfToken);
  if ("container" in setting)
    return [sweepContainer(setting.container, setting.width)];
  return [setting];
}

// A variant as the sweep reads it; `plautus check --sweep` reads its
// tokens here too, so both name and check a variant alike.
export function toVariant(spec: SweepSetting | SweepVariant): Variant {
  const variant: SweepVariant =
    typeof spec === "object" && "axes" in spec ? spec : { axes: spec };
  const settings: readonly SweepSetting[] = Array.isArray(variant.axes)
    ? variant.axes
    : [variant.axes];
  const axes = settings.flatMap(axesOf);
  const families = new Set<string>();
  for (const axis of axes) {
    if (families.has(axis.axis))
      throw new Error(
        `plautus: a sweep variant sets the ${axis.axis} axis twice`,
      );
    families.add(axis.axis);
  }
  return {
    name:
      variant.name ?? (axes.map((axis) => axis.name).join("-") || "default"),
    axes,
    rules: variant.rules,
  };
}

// One case with its name kept beside its params, so a finding names
// it without encoding the params again.
export interface CaseOf {
  readonly params: Readonly<Record<string, SweepCaseValue>>;
  readonly name: string;
}

// Past this many, a list grown by one value multiplies the run, so a
// sweep says so rather than run for hours.
const MAX_CASES = 256;

// A query param name a URL carries as written, so a case's name reads
// the same in the baseline as in the address bar.
const PARAM_NAME = /^[\w.-]+$/;

// A value as an error names it; JSON can't write a function, a
// symbol, a bigint or a cycle, so those are named by their type.
function shown(value: unknown): string {
  if (typeof value === "number") return String(value);
  try {
    return JSON.stringify(value) ?? typeof value;
  } catch {
    return typeof value;
  }
}

// Every combination of `cases`' values, the first param's slowest, in
// the order given, or a reason it can't be read: no param, a bad
// name, an empty list, a value that isn't a string, finite number or
// boolean, a value listed twice, or more than `MAX_CASES` cases. The
// sweep and `plautus check`'s config read it alike.
export function casesOf(cases: unknown): CaseOf[] {
  if (typeof cases !== "object" || cases === null || Array.isArray(cases))
    throw new Error(
      `expected an object of query params, each a list of values, as { kind: ["primary", "secondary"] }, not ${shown(cases)}`,
    );
  const entries = Object.entries(cases);
  if (entries.length === 0)
    throw new Error(
      'names no query param: give one or more, each a list of values, as { kind: ["primary", "secondary"] }',
    );
  const lists: [string, SweepCaseValue[]][] = [];
  for (const [key, values] of entries) {
    if (!PARAM_NAME.test(key))
      throw new Error(
        `${JSON.stringify(key)} isn't a query param name: use letters, digits, ".", "_" or "-"`,
      );
    if (!Array.isArray(values))
      throw new Error(
        `${key}: expected a list of values, not ${shown(values)}`,
      );
    if (values.length === 0) throw new Error(`${key} lists no value`);
    const list: SweepCaseValue[] = [];
    for (const value of values) {
      const ok =
        typeof value === "string" ||
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value));
      if (!ok)
        throw new Error(
          `${key}: a value is a string, a finite number or a boolean, not ${shown(value)}`,
        );
      if (list.some((seen) => String(seen) === String(value)))
        throw new Error(`${key} lists ${shown(value)} twice`);
      list.push(value);
    }
    lists.push([key, list]);
  }
  const total = lists.reduce((product, [, list]) => product * list.length, 1);
  if (total > MAX_CASES)
    throw new Error(
      `make ${total} cases (${lists.map(([, list]) => list.length).join(" x ")}), more than the ${MAX_CASES} a sweep takes: split them across sweeps`,
    );
  let product: { params: Record<string, SweepCaseValue>; parts: string[] }[] = [
    { params: {}, parts: [] },
  ];
  for (const [key, list] of lists)
    product = product.flatMap((before) =>
      list.map((value) => ({
        params: { ...before.params, [key]: value },
        parts: [...before.parts, `${key}=${encodeURIComponent(value)}`],
      })),
    );
  return product.map(({ params, parts }) => ({
    params,
    name: parts.join(","),
  }));
}

// `url` with `params` set, beside the params it has. A relative URL
// stays relative, so `plautus check` resolves it against `baseUrl`.
export function withParams(
  url: string,
  params: Readonly<Record<string, SweepCaseValue>>,
): string {
  const absolute = URL.canParse(url);
  const parsed = new URL(url, "http://plautus.invalid");
  for (const [key, value] of Object.entries(params))
    parsed.searchParams.set(key, String(value));
  if (absolute) return parsed.href;
  const path = url.startsWith("/") ? parsed.pathname : parsed.pathname.slice(1);
  return `${path}${parsed.search}${parsed.hash}`;
}

// The URL each case's params are set on, when no `open` loads a case:
// the page's own, which must be a document's address to load again.
function caseBase(page: SweepPage): string {
  const reason =
    !page.url || !page.goto
      ? "this page has no url() and goto() to load it with"
      : undefined;
  const at = page.url?.() ?? "";
  const protocol = URL.canParse(at) ? new URL(at).protocol : "";
  if (reason === undefined && ["http:", "https:", "file:"].includes(protocol))
    return at;
  throw new PlautusError(
    "PL_USAGE",
    `plautus: sweep: cases opens each case by setting its params on the page's URL, and ${reason ?? `the page is at ${at === "" ? "no URL" : at}, which has no params to set`}: goto the page first, or pass open, which gets each case`,
  );
}

// The compiler pairs `{ rule }` with a union of at most 25 rules, so a
// bare name is narrowed to its entry by the check a parsed one takes.
function toRule(rule: RuleName | SweepRule): SweepRule {
  if (typeof rule !== "string") return rule;
  const job = { rule };
  if (!isRuleJob(job)) throw new Error(`plautus: ${rule}: bad options`);
  return job;
}

const settingOf = (axis: SweepAxis | FailAxis): string =>
  "glob" in axis ? axis.glob : axis.name;

// The settings a variant makes that can change `rule`. A variant whose
// settings match one that already ran the rule would find the same.
function signature(variant: Variant, rule: RuleName): string {
  return variant.axes
    .filter((axis) => axis.rules.includes(rule))
    .map((axis) => `${axis.axis}=${settingOf(axis)}`)
    .sort()
    .join(" ");
}

// A case leads, so a sweep without cases names its findings as it
// always has, and its baseline doesn't churn.
const keyOf = (entry: Omit<SweepEntry, "message">): string =>
  [
    ...(entry.case === undefined ? [] : [entry.case]),
    entry.variant,
    entry.rule,
    entry.kind,
    entry.path,
  ].join(" | ");

// `search` ignores a RegExp's `lastIndex`, so a `g` flag can't make
// every other finding slip past.
const matches = (want: string | RegExp | undefined, value: string): boolean =>
  want === undefined ||
  (typeof want === "string" ? want === value : value.search(want) !== -1);

function ignored(entry: SweepEntry, ignore: readonly SweepIgnore[]): boolean {
  return ignore.some(
    (match) =>
      (match.case === undefined ||
        (entry.case !== undefined && matches(match.case, entry.case))) &&
      matches(match.variant, entry.variant) &&
      matches(match.rule, entry.rule) &&
      matches(match.kind, entry.kind) &&
      matches(match.path, entry.path),
  );
}

async function defaultSettle(page: SweepPage): Promise<void> {
  await settlePage(page, { finish: true });
}

// Every rule's name is a key of RULES, which the compiler
// holds complete, so a baseline reads back whatever rule it holds.
function isRuleName(value: unknown): value is RuleName {
  return typeof value === "string" && Object.hasOwn(RULES, value);
}

function isEntry(value: unknown): value is SweepEntry {
  if (typeof value !== "object" || value === null) return false;
  const field = (name: string): unknown => Reflect.get(value, name);
  return (
    (field("case") === undefined || typeof field("case") === "string") &&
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
    ({ case: name, variant, rule, kind, path, message }) => ({
      ...(name === undefined ? {} : { case: name }),
      variant,
      rule,
      kind,
      path,
      message,
    }),
  );
  return new TextEncoder().encode(`${JSON.stringify(fields, null, 2)}\n`);
}

// A usage error, because the list a test passes is what's wrong.
function readCases(cases: unknown): CaseOf[] {
  try {
    return casesOf(cases);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new PlautusError("PL_USAGE", `plautus: sweep: cases ${reason}`, {
      cause: error,
    });
  }
}

// A check rather than a cast, so `open` gets its typed case only when
// each param is one of the values `cases` lists, as `casesOf` built.
function isCaseOf<C extends SweepCases>(
  params: unknown,
  cases: C | undefined,
): params is SweepCase<C> {
  return Object.entries(cases ?? {}).every(([key, values]) =>
    values.some((value) => value === Reflect.get(Object(params), key)),
  );
}

// Runs every variant of every case and returns the findings by name,
// the first of each kept. Axes left set by one variant are reset
// before the next that doesn't set them, and all are reset at the
// end; a sweep that loaded its cases at their URLs loads the page's
// own again.
async function collectSweep<P extends SweepPage, C extends SweepCases>(
  page: P,
  options: SweepOptions<P, C>,
): Promise<Map<string, SweepEntry>> {
  // Read before the page is touched, so a bad list fails at once, as
  // does a page whose URL can't carry the params.
  const cases =
    options.cases === undefined ? undefined : readCases(options.cases);
  const base =
    cases === undefined || options.open !== undefined
      ? undefined
      : caseBase(page);
  const variants = (options.variants ?? [{ axes: [] }]).map(toVariant);
  const listed = (options.rules ?? DEFAULT_RULES).map(toRule);
  // A rule a variant names runs there even when the sweep's list lacks
  // it, and only on the variants that name it.
  const onlyNamed = new Set(
    variants
      .flatMap((variant) => variant.rules ?? [])
      .filter((rule) => !listed.some((entry) => entry.rule === rule)),
  );
  // A stepped rule tabs, hovers or forces states, and can leave a
  // menu open behind it, so the rules that read the page at rest run
  // first, whatever the list's order.
  const rules = [...listed, ...[...onlyNamed].map(toRule)].toSorted(
    (a, b) => ruleRank(a.rule) - ruleRank(b.rule),
  );
  // A key a rule doesn't read fails before the page is touched, and
  // each rule gets only the defaults of the sweep's own options.
  for (const entry of rules) {
    const unread = unreadKey(entry.rule, entry.options ?? {});
    if (unread !== undefined) throw new Error(`plautus: sweep: ${unread}`);
  }
  const defaults = defaultsOf(options);
  const ignore = options.ignore ?? [];
  const settle = options.settle ?? defaultSettle;
  const start: SweepStart = { viewport: page.viewportSize() };
  // `feedback` reads the requests the tracker counts, so a sweep that
  // holds it tracks them from the start.
  if (rules.some((entry) => entry.rule === "feedback"))
    await trackSweepRequests(page, "the feedback rule");
  const applied = new Map<string, SweepAxis>();
  const found = new Map<string, SweepEntry>();
  const setAxes = async (variant: Variant, when: string): Promise<void> => {
    for (const axis of variant.axes) {
      if ((axis.when ?? "before-open") !== when) continue;
      await axis.apply(page, start);
      applied.set(axis.axis, axis);
    }
  };
  // An axis set before the page opens outlives the navigation, so one
  // the next variant replaces only after the page opens goes first, or
  // the page would open under it. One set after the page opens goes
  // first when the next sets its family another way, since its apply
  // keeps what it finds set (`zoom` then `zoom=1.5` would stay at 2).
  // Any set after the page opens goes before another one opens, since
  // an offline browser can't open it.
  const resetOthers = async (
    variant: Variant,
    opens: boolean,
  ): Promise<void> => {
    for (const [family, axis] of applied) {
      const own = variant.axes.find((next) => next.axis === family);
      if (
        own &&
        !(opens && axis.when === "after-open") &&
        !(
          own.when === "after-open" &&
          ((axis.when ?? "before-open") !== own.when || axis.name !== own.name)
        )
      )
        continue;
      await axis.reset(page, start);
      applied.delete(family);
    }
  };
  const runRule = async (
    visit: CaseOf | undefined,
    variant: Variant,
    entry: SweepRule,
  ): Promise<void> => {
    const scope =
      entry.scope ?? (entry.rule === "ring" ? RING_GROUPS : undefined);
    const job = {
      rule: entry.rule,
      options: { ...defaults, ...entry.options },
    };
    // invariant: sweepRules checked each entry's keys against its rule,
    // and the defaults are keys every rule reads.
    if (!isRuleJob(job)) throw new Error(`plautus: ${entry.rule}: bad options`);
    const findings = await audit(
      scope === undefined ? page : page.locator(scope),
      [job],
    );
    for (const finding of findings) {
      const named: SweepEntry = {
        ...(visit === undefined ? {} : { case: visit.name }),
        variant: variant.name,
        ...finding,
      };
      const name = keyOf(named);
      if (!ignored(named, ignore) && !found.has(name)) found.set(name, named);
    }
  };
  const open = async (
    visit: CaseOf | undefined,
    first: boolean,
  ): Promise<void> => {
    const params = visit?.params ?? {};
    if (options.open) {
      // invariant: casesOf built each case from `cases`' own values.
      if (!isCaseOf(params, options.cases))
        throw new Error(`plautus: sweep: ${visit?.name} isn't a case`);
      await options.open(page, params);
    } else if (first && base !== undefined)
      await page.goto?.(withParams(base, params));
  };
  // One variant on one case, apart from the loops so they stay
  // shallow; `ran` is this case's, since each case is another page.
  const runVariant = async (
    visit: CaseOf | undefined,
    variant: Variant,
    first: boolean,
    ran: readonly Set<string>[],
  ): Promise<void> => {
    await resetOthers(
      variant,
      options.open !== undefined || (first && base !== undefined),
    );
    await setAxes(variant, "before-open");
    await open(visit, first);
    await setAxes(variant, "after-open");
    await settle(page);
    // An axis set after the page opened moves the page itself, which
    // `shift` would charge to the page, so it waits for a variant
    // without one.
    const moved = variant.axes.some((axis) => axis.when === "after-open");
    for (const [index, entry] of rules.entries()) {
      if (moved && entry.rule === "shift") continue;
      const seen = ran[index];
      const key = signature(variant, entry.rule);
      const runs = variant.rules
        ? variant.rules.includes(entry.rule)
        : !onlyNamed.has(entry.rule) && seen !== undefined && !seen.has(key);
      if (!runs) continue;
      seen?.add(key);
      await runRule(visit, variant, entry);
    }
  };
  try {
    for (const visit of cases ?? [undefined]) {
      // Each case is another page, so every rule runs on it afresh.
      const ran = rules.map(() => new Set<string>());
      for (const [at, variant] of variants.entries())
        await runVariant(visit, variant, at === 0, ran);
    }
  } finally {
    for (const axis of applied.values()) await axis.reset(page, start);
  }
  if (base !== undefined) await page.goto?.(base);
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
 * Runs the design rules on a page under each variant, for each case
 * of `cases` when it has them, and holds the findings to the baseline
 * named `name`, or after the running test, beside the test file. The
 * first run writes it (outside `CI`); after that a finding it doesn't
 * list fails, and so does a listed one the page doesn't produce.
 * `PLAUTUS_UPDATE=1` rewrites only the entries that moved, keeping
 * the rest as they were. Resolves with the findings when it holds;
 * rejects with a message naming each finding and its principle.
 */
export async function sweep<
  P extends SweepPage,
  const C extends SweepCases = SweepCases,
>(page: P, options: SweepOptions<P, C>): Promise<SweepReport> {
  const { name, testFile } = resolveBaseline(
    "sweep",
    options.name,
    options.testFile,
  );
  const found = await collectSweep(page, options);
  const env = processEnv();
  const ignore = options.ignore ?? [];
  const paths = baselinePaths(
    testFile,
    name,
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
    name,
    "sweep",
    sweepJson(merged),
    { ...options, testFile },
    () => `${count(fresh.length)} new, ${count(stale.length)} gone`,
  );
  const findings = sorted([...found.values()]);
  if (state.status === "missing") {
    throw new Error(
      failureMessage(`sweep(${JSON.stringify(name)})`, baselineFailure(state)),
    );
  }
  if (state.status === "written") {
    return {
      name,
      path: state.path,
      status: state.reason === "update" ? "updated" : "written",
      findings,
    };
  }
  if (fresh.length > 0 || stale.length > 0) {
    writeFileAtomic(state.artifactPath, sweepJson([...found.values()]));
    throw new Error(
      sweepMessage(name, fresh, stale, shownPath(state.artifactPath)),
    );
  }
  return { name, path: state.path, status: "held", findings };
}
