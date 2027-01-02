// The page side of the design rules: one function that runs inside the
// page and holds every rule, so each check is one evaluate and the
// shared pieces (element paths, ink boxes, baselines, clipping) are
// written once. It reads nothing from this module at run time, since
// only its source reaches the page; the types are for the node side.

import type { AxeSweepOptions } from "./a11y.ts";
import type {
  AlignedOptions,
  ContrastOptions,
  DialogOptions,
  FeedbackOptions,
  HoldStillOptions,
  PageOverflowOptions,
  PitchOptions,
  ProximityOptions,
  ReadableOptions,
  RuleDefaults,
  RuleJob,
  RuleOptionsByName,
  RulesPage,
  ShiftOptions,
  SingleRingOptions,
  SpacingOptions,
  StatesOptions,
  StrayScrollOptions,
  TabOptions,
  TabularOptions,
  TargetSizeOptions,
  TokensOptions,
  TouchOptions,
} from "./rules.ts";

/** An edge the `aligned` rule holds elements to. */
export type RuleEdge =
  | "inline-start"
  | "inline-end"
  | "top"
  | "bottom"
  | "center-x"
  | "center-y"
  | "baseline"
  | "cap-center";

/** The design rules, by the short name a finding carries. */
export type RuleName =
  | "aligned"
  | "pitch"
  | "fits"
  | "borders"
  | "overflow"
  | "ring"
  | "clickable"
  | "states"
  | "tokens"
  | "spacing"
  | "proximity"
  | "target"
  | "readable"
  | "scroll"
  | "images"
  | "focus"
  | "still"
  | "shift"
  | "order"
  | "motion"
  | "touch"
  | "contrast"
  | "tabular"
  | "icons"
  | "breaks"
  | "collide"
  | "nearly"
  | "feedback"
  | "dialog"
  | "axe";

// The rules a page can't hold in one evaluate: a state forced through
// DevTools, Tab pressed, time let pass between two reads, requests
// waited out, a dialog opened and closed, or axe-core loaded from the
// node side. Each runs in steps, and takes its marks off when done.
export type SteppedRule =
  | "states"
  | "focus"
  | "still"
  | "order"
  | "touch"
  | "feedback"
  | "dialog"
  | "axe";

const STEPPED = new Set<RuleName>([
  "states",
  "focus",
  "still",
  "order",
  "touch",
  "feedback",
  "dialog",
  "axe",
]);

export function isStepped(rule: RuleName): rule is SteppedRule {
  return STEPPED.has(rule);
}

// Where a rule runs among the others, whatever order they're listed in.
// `shift` leads, since a hover probe moves things too, then the rules
// that read the page at rest. `touch` leads the stepped ones, because
// Tab mounts what a field opens on focus, such as a date picker's
// calendar, whose hidden days `touch` would then probe.
export function ruleRank(rule: RuleName): number {
  if (rule === "shift") return 0;
  if (!isStepped(rule)) return 1;
  return rule === "touch" ? 2 : 3;
}

// `plautus check`'s `--cls` budget: the score the `shift` rule holds a
// page to, read without moving its mark, so a `shift` rule in the same
// run still measures the load.
export async function readLayoutShift(page: RulesPage): Promise<number> {
  const result: RuleResult = await page
    .locator(":root")
    .evaluateAll(measureRules, {
      rule: "shift",
      tolerance: 0.5,
      hidden: "",
      unstableIds: "",
      unstableClasses: "",
      tooltipTriggers: "",
      peek: true,
    });
  return result.score ?? 0;
}

type OwnKey<R extends RuleName> = Exclude<
  keyof RuleOptionsByName[R],
  keyof RuleDefaults
>;

// The options each rule reads beyond the defaults. A key set on a rule
// that doesn't read it would do nothing, so it fails where it's
// written; the type holds each list to the rule's options interface.
const OWN_KEYS: { readonly [R in RuleName]: readonly OwnKey<R>[] } = {
  aligned: ["edge", "ink"],
  pitch: ["grid", "skip"],
  fits: [],
  borders: [],
  overflow: ["vertical"],
  ring: ["skip"],
  clickable: [],
  states: ["states"],
  tokens: ["colors", "fontSizes", "lineHeights", "fontWeights", "fromRoot"],
  spacing: ["scale"],
  proximity: ["items", "ratio"],
  target: ["min"],
  readable: ["minPx", "maxLineChars"],
  scroll: ["maxPx"],
  images: [],
  focus: ["max"],
  still: ["ms"],
  shift: ["maxShift"],
  order: ["max"],
  motion: [],
  touch: ["max"],
  contrast: ["minRatio"],
  tabular: ["include"],
  icons: [],
  breaks: [],
  collide: [],
  nearly: [],
  feedback: ["within", "include"],
  dialog: ["close", "scrollLock", "timeoutMs"],
  axe: [
    "tags",
    "runOnly",
    "include",
    "exclude",
    "disableRules",
    "allowMissing",
  ],
};

const DEFAULT_KEYS: readonly (keyof RuleDefaults)[] = [
  "hidden",
  "tolerance",
  "unstableIds",
  "unstableClasses",
  "tooltips",
  "tooltipTriggers",
  "hoverTimeoutMs",
  "hoverBudgetMs",
];

export const OPTION_KEYS: readonly string[] = [
  ...Object.values(OWN_KEYS).flat(),
  ...DEFAULT_KEYS,
];

export function ownKeys(rule: RuleName): readonly string[] {
  return OWN_KEYS[rule];
}

export function isDefaultKey(key: string): boolean {
  const keys: readonly string[] = DEFAULT_KEYS;
  return keys.includes(key);
}

// The defaults out of a bag that holds other fields too, such as a
// sweep's options, so only what every rule reads passes on.
export function defaultsOf(options: RuleDefaults): RuleDefaults {
  return Object.fromEntries(
    Object.entries(options).filter(([key]) => isDefaultKey(key)),
  );
}

// invariant: read by key only after `unreadKey` held the call to its
// rule's keys, so one bag serves the shared steps and the config.
export type AnyRuleOptions = Partial<AlignedOptions> &
  PitchOptions &
  PageOverflowOptions &
  SingleRingOptions &
  StatesOptions &
  TokensOptions &
  SpacingOptions &
  ProximityOptions &
  TargetSizeOptions &
  ReadableOptions &
  StrayScrollOptions &
  TouchOptions &
  TabOptions &
  HoldStillOptions &
  ContrastOptions &
  TabularOptions &
  ShiftOptions &
  FeedbackOptions &
  DialogOptions &
  AxeSweepOptions;

// A job built from checked data, such as a parsed config entry, whose
// rule and options the compiler can't pair.
export function isRuleJob(job: {
  readonly rule: RuleName;
  readonly options?: object;
}): job is RuleJob {
  return unreadKey(job.rule, job.options ?? {}) === undefined;
}

// Why `options` can't go to `rule`, or undefined when every key is one
// it reads.
export function unreadKey(rule: RuleName, options: object): string | undefined {
  const own = ownKeys(rule);
  const key = Object.keys(options).find(
    (name) => !own.includes(name) && !isDefaultKey(name),
  );
  if (key === undefined) return undefined;
  const reads = own.length > 0 ? own.join(", ") : "no options of its own";
  return `${rule} doesn't read ${key}; it reads ${reads}, beside the defaults every rule reads`;
}

// The steps of a rule the node side drives between evaluates, since
// forcing a state, pressing Tab and waiting can't happen in one: `mark`
// numbers the elements it holds with `data-plautus-mark`, `focus` focuses
// the first, `rects` reads one and its siblings, `active` reads the
// focused one, `boxes` reads every box, `shown` reads one element's
// visibility, or without an id names every marked one that shows, and
// `focusShown` reads it after focusing the element,
// `frame` reads a frame with each other stop it holds focused, and
// `clear` takes the marks off. The `dialog` rule's own: `opened` waits
// for the dialog its trigger opened and for focus to move into it,
// `within` reads where focus is, `behind` reads what lies behind it,
// `scrolled` waits to see whether the page behind scrolled, and
// `closed` waits for it to close and for focus to come back.
export type RuleStep =
  | "mark"
  | "focus"
  | "rects"
  | "active"
  | "boxes"
  | "shown"
  | "focusShown"
  | "frame"
  | "opened"
  | "within"
  | "behind"
  | "scrolled"
  | "closed"
  | "clear";

// The design tokens the `tokens` rule allows, as CSS values; `null` leaves
// a kind unchecked unless the root's custom properties hold some.
export interface RuleTokens {
  readonly colors: readonly string[] | null;
  readonly fontSizes: readonly string[] | null;
  readonly lineHeights: readonly string[] | null;
  readonly fontWeights: readonly string[] | null;
  readonly fromRoot: boolean;
}

// What the node side asks for: plain data, since it crosses into the
// page. The pattern options travel as RegExp literals.
export interface RuleRequest {
  readonly rule: RuleName;
  readonly tolerance: number;
  readonly edge?: RuleEdge;
  readonly ink?: boolean;
  readonly grid?: number;
  readonly vertical?: boolean;
  readonly skip?: string;
  readonly hidden: string;
  readonly unstableIds: string;
  readonly unstableClasses: string;
  readonly tooltipTriggers: string;
  readonly step?: RuleStep;
  readonly jobs?: readonly RuleRequest[];
  readonly id?: number;
  readonly mark?: number;
  readonly max?: number;
  readonly tokens?: RuleTokens;
  readonly scale?: readonly number[];
  readonly items?: string;
  readonly ratio?: number;
  readonly min?: number;
  readonly minPx?: number;
  readonly maxLineChars?: number;
  readonly maxPx?: number;
  readonly minRatio?: number;
  readonly include?: string;
  readonly maxShift?: number;
  // `shift` reads without moving its mark, for `plautus check`'s
  // budget, so a `shift` rule in the same run measures the same load.
  readonly peek?: boolean;
  // `dialog`: the selector of the control that closes it, when not
  // Escape; how long each wait lasts; and where the page was scrolled
  // before the wheel.
  readonly close?: string;
  readonly timeoutMs?: number;
  readonly scrolledFrom?: { readonly top: number; readonly left: number };
}

/** What one finding names: `kind` and `path` stay put across runs. */
export interface RuleProblem {
  readonly kind: string;
  readonly path: string;
  readonly message: string;
  /** Set only when several rules measured in one evaluate. */
  readonly rule?: RuleName;
}

// Truncated text with no full value at rest, marked with
// `data-plautus-hover="<id>"`: a title set on hover or a tooltip in a
// portal only shows once the pointer is there, which needs the node side.
interface RuleHover {
  readonly id: string;
  readonly full: string;
  readonly problem: RuleProblem;
}

export interface RuleResult {
  readonly checked: number;
  readonly problems: RuleProblem[];
  readonly summary: string;
  readonly hover: RuleHover[];
  readonly marks?: RuleMark[];
  readonly boxes?: RuleBox[];
  readonly active?: RuleActive | null;
  /** How many elements past `max` went unchecked. */
  readonly past?: number;
  /** `shift`: the largest session window's layout shift score. */
  readonly score?: number;
  /** In a batch, each job's own count, in job order. */
  readonly outcomes?: readonly {
    readonly checked: number;
    readonly summary: string;
    readonly past: number;
  }[];
  /**
   * `frame`: with each other stop the frame holds focused, the frame's
   * look, and that stop's own at rest and focused.
   */
  readonly looks?: readonly {
    readonly frame: RuleLook;
    readonly rest: RuleLook;
    readonly on: RuleLook;
  }[];
  /** `dialog`: what the step read of the dialog and of focus. */
  readonly dialog?: RuleDialog;
}

// What a `dialog` step reads, the same shape from every step so the
// node side reads one: the dialog the trigger opened ("" until one
// did), where focus is (null on the page itself), and what that step
// measured besides.
export interface RuleDialog {
  readonly path: string;
  readonly shown: boolean;
  // Its Tab stops, marked 1 and up; the trigger is mark 0.
  readonly stops: number;
  // The marks of where focus landed on opening, and of the control
  // `close` names, or -1.
  readonly start: number;
  readonly close: number;
  readonly focus: string | null;
  readonly inside: boolean;
  readonly onTrigger: boolean;
  // Still in the document and drawn, so focus can go back to it.
  readonly triggerShown: boolean;
  // `behind`: how many controls outside it were sampled, and the
  // paths of those that still take focus and reach assistive tech.
  readonly behind: number;
  readonly reachable: readonly string[];
  // `behind`: where to wheel the page from, and which way it can go;
  // null when the document doesn't scroll at all.
  readonly scroll: {
    readonly top: number;
    readonly left: number;
    readonly x: number;
    readonly y: number;
    readonly dy: number;
  } | null;
  // `scrolled`: how far the document moved, in CSS px.
  readonly moved: number;
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// How an element draws its edges, read at rest and focused, so the node
// side can weigh the change by contrast. Every color is opaque: `fill`
// is the background composited on `backdrop`, the first opaque color
// behind the element.
export interface RuleLook {
  readonly outline: {
    readonly style: string;
    readonly width: number;
    readonly color: string;
    readonly offset: number;
  };
  // Every layer, because a double ring's contrast can sit in any.
  readonly shadows: readonly {
    readonly color: string;
    readonly inset: boolean;
  }[];
  readonly borders: readonly {
    readonly width: number;
    readonly color: string;
  }[];
  readonly fill: string;
  readonly backdrop: string;
  // An icon's paint: an SVG shape's fill, or its stroke when unfilled;
  // transparent when it isn't one or doesn't render.
  readonly ink?: string;
  // For `focus`, what else can draw the element's ring, by name: its
  // ::before and ::after, and a wrapper or child whose box fits its own.
  readonly parts?: readonly RuleLookPart[];
}

interface RuleLookPart {
  readonly who: string;
  readonly look: RuleLook;
  // A wrapper that holds other stops too, by its number, whose ring
  // counts only once no other stop it holds is seen to draw it.
  readonly frame?: number;
}

// An element a stepped rule holds, by its mark, so the node side can
// find it again between steps.
export interface RuleMark {
  readonly id: number;
  readonly path: string;
  readonly box: Box;
  readonly siblings: readonly RuleBox[];
  readonly look: RuleLook | null;
  // For `touch`, because the driver forces hover on a control's
  // ancestors and must know whether it showed at rest: only the
  // controls `touch` marks carry these two fields.
  readonly shown?: boolean;
  readonly ancestors?: readonly number[];
  // Half the line height, the row tolerance reading order allows.
  readonly row: number;
  readonly rtl: boolean;
  // A field for text, which Tab reaches in every browser.
  readonly field: boolean;
}

export interface RuleBox {
  readonly key: string;
  readonly path: string;
  readonly box: Box;
}

// The focused element, read after each Tab, since only the browser
// knows where Tab took focus.
interface RuleActive {
  readonly id: number;
  readonly path: string;
  readonly look: RuleLook;
  // The element that covers every point of it, or null.
  readonly coveredBy: string | null;
}

interface Band {
  readonly out: Box;
  readonly in: Box;
}

interface Edge {
  readonly kind: string;
  readonly band: Band;
}

export async function measureRules(
  roots: Element[],
  baseRequest: RuleRequest,
): Promise<RuleResult> {
  await document.fonts.ready;
  let request = baseRequest;
  let { tolerance } = request;
  // A line box may seem to cross its box's top or bottom edge by this
  // much, since the browser snaps text rects to whole pixels.
  const LINE_SLACK = 1;
  const SIDES = ["top", "right", "bottom", "left"] as const;
  const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
  const patterns = new Map<string, RegExp | null>();
  const pattern = (literal: string): RegExp | null => {
    let compiled = patterns.get(literal);
    if (compiled === undefined) {
      const end = literal.lastIndexOf("/");
      compiled =
        literal === ""
          ? null
          : new RegExp(literal.slice(1, end), literal.slice(end + 1));
      patterns.set(literal, compiled);
    }
    return compiled;
  };
  // `search` ignores `lastIndex`, so a `g` flag can't skip a match.
  const matches = (text: string, by: RegExp | null): boolean =>
    by !== null && text.search(by) !== -1;
  let unstableId = pattern(request.unstableIds);
  let unstableClass = pattern(request.unstableClasses);

  // A frozen page's clock holds requestAnimationFrame and
  // performance.now, so a step waits on the ones freeze kept.
  const kept: unknown = Reflect.get(window, "__plautusTimers");
  const keep = (name: string): unknown =>
    typeof kept === "object" && kept !== null
      ? Reflect.get(kept, name)
      : undefined;
  const nextFrame = (): Promise<void> =>
    new Promise((done) => {
      const next = (): void => done();
      const frame = keep("requestAnimationFrame");
      if (typeof frame === "function") Reflect.apply(frame, undefined, [next]);
      else requestAnimationFrame(next);
    });
  const realNow = (): number => {
    const now = keep("now");
    const read: unknown =
      typeof now === "function" ? Reflect.apply(now, undefined, []) : undefined;
    return typeof read === "number" ? read : performance.now();
  };

  // The composed tree: an open shadow root's host, and a frame's
  // element, are parents too. Closed shadow roots and cross-origin
  // frames stay unreachable, and rules skip what they can't reach.
  // Node kinds by number, not `instanceof`: a frame's nodes are
  // instances of that frame's constructors, not this realm's.
  const isTextNode = (node: Node): node is Text => node.nodeType === 3;
  const isElementNode = (node: Node): node is Element => node.nodeType === 1;
  const shadowHostOf = (el: Element): Element | null => {
    const root: unknown = el.getRootNode();
    if (root === null || typeof root !== "object" || !("host" in root))
      return null;
    const host: unknown = Reflect.get(root, "host");
    if (host === null || typeof host !== "object" || !("nodeType" in host))
      return null;
    // eslint-disable-next-line typescript/consistent-type-assertions -- a shadow root's host, in its own realm
    return host as Element;
  };
  const frameElementOf = (doc: Document): Element | null =>
    doc.defaultView?.frameElement ?? null;
  const frameDocumentOf = (el: Element): Document | null => {
    if (el.tagName !== "IFRAME") return null;
    try {
      const doc: unknown = Reflect.get(el, "contentDocument");
      if (doc === null || typeof doc !== "object" || !("body" in doc))
        return null;
      // eslint-disable-next-line typescript/consistent-type-assertions -- the frame's document, in its own realm
      return doc as Document;
    } catch {
      return null;
    }
  };
  const up = (el: Element): Element | null =>
    el.parentElement ?? shadowHostOf(el) ?? frameElementOf(el.ownerDocument);
  const closestUp = (el: Element, selector: string): Element | null => {
    for (let node: Element | null = el; node; node = up(node)) {
      if (node.matches(selector)) return node;
    }
    return null;
  };
  const containsUp = (root: Element, el: Element): boolean => {
    for (let node: Element | null = el; node; node = up(node)) {
      if (node === root) return true;
    }
    return false;
  };
  const composedChildren = (el: Element): Element[] => {
    if (el.shadowRoot) return [...el.shadowRoot.children];
    return [...el.children];
  };

  // A short CSS path: up to four steps, ending early at an id or a test
  // id. Ids a framework generates change on every mount, so the path
  // steps past them, as it drops hashed classes. Crossing into a
  // shadow tree marks the host step `::shadow`; crossing into a
  // frame prefixes the frame element's own path with ` >> `.
  const path = (el: Element): string => {
    const steps: string[] = [];
    let framePrefix = "";
    let crossedShadow = false;
    let node: Element | null = el;
    while (node && steps.length < 4) {
      if (node === node.ownerDocument.documentElement) {
        const frame = frameElementOf(node.ownerDocument);
        if (!frame) break;
        framePrefix = `${path(frame)} >> `;
        break;
      }
      const tag = node.tagName.toLowerCase();
      const testId = node.getAttribute("data-testid");
      const suffix = crossedShadow ? "::shadow" : "";
      crossedShadow = false;
      if (node.id && !matches(node.id, unstableId)) {
        steps.unshift(`${tag}#${CSS.escape(node.id)}${suffix}`);
        break;
      }
      if (testId) {
        steps.unshift(`${tag}[data-testid="${testId}"]${suffix}`);
        break;
      }
      const classes = [...node.classList]
        .filter((c) => !matches(c, unstableClass))
        .slice(0, 2);
      let step = tag + classes.map((c) => `.${CSS.escape(c)}`).join("");
      const parent: Element | null = node.parentElement;
      if (parent) {
        const tagName = node.tagName;
        const same = [...parent.children].filter(
          (child) => child.tagName === tagName,
        );
        if (same.length > 1) step += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      steps.unshift(step + suffix);
      if (parent) {
        node = parent;
      } else {
        const host = shadowHostOf(node);
        if (!host) break;
        crossedShadow = true;
        node = host;
      }
    }
    return framePrefix + steps.join(" > ");
  };

  // Computed styles memoize for this one measurement: elements
  // are read many times per rule and do not change mid-evaluate,
  // since mutations between steps land in later evaluates.
  // perf[fits]: this page-side measurement is ~4 ms on the
  // rules fixture; the rule total sits in node-side hover
  // probes for truncated text (rules.ts), ~144 ms median
  // there after one page-side wait per probe (was 255 ms).
  const styleCache = new WeakMap<Element, Map<string, CSSStyleDeclaration>>();
  const style = (el: Element, pseudo?: string): CSSStyleDeclaration => {
    const key = pseudo ?? "";
    let byPseudo = styleCache.get(el);
    if (!byPseudo) {
      byPseudo = new Map();
      styleCache.set(el, byPseudo);
    }
    let hit = byPseudo.get(key);
    if (!hit) {
      hit = getComputedStyle(el, pseudo);
      byPseudo.set(key, hit);
    }
    return hit;
  };
  const num = (value: string): number => Number.parseFloat(value);
  const side = (s: CSSStyleDeclaration, part: string): string =>
    s.getPropertyValue(part);
  const visible = (el: Element): boolean =>
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const alpha = (color: string): number => {
    if (color === "transparent") return 0;
    // compat: oklch() and color() hold their alpha after a slash.
    const inner = /\(([^)]*)\)/.exec(color)?.[1] ?? "";
    return num(inner.split("/")[1] ?? inner.split(",")[3] ?? "1");
  };
  // compat: a computed color keeps the function it was written in.
  const shadowColor = (layer: string): string =>
    /[a-z]+\([^)]*\)/.exec(layer)?.[0] ?? "transparent";
  // Every element under a root in the composed tree: light
  // children, open shadow trees, same-origin frames, never a
  // closed root or a cross-origin frame.
  const all = (root: Element): Element[] => {
    const native = [root, ...root.querySelectorAll("*")];
    if (!native.some((el) => el.shadowRoot || el.tagName === "IFRAME"))
      return native;
    const out: Element[] = [];
    const walk = (el: Element): void => {
      out.push(el);
      for (const child of el.children) walk(child);
      if (el.shadowRoot) {
        for (const child of el.shadowRoot.children) walk(child);
      }
      const frameDoc = frameDocumentOf(el);
      if (frameDoc?.body) walk(frameDoc.body);
    };
    walk(root);
    return out;
  };
  const inside = (root: Element): Element[] => all(root).slice(1);
  const rtl = (el: Element): boolean => style(el).direction === "rtl";
  const hiddenClass = (el: Element): boolean =>
    request.hidden !== "" && closestUp(el, request.hidden) !== null;

  // The font's ascent and descent, as the layout uses them: a text
  // rect alone doesn't say where the baseline sits in it.
  const metrics = (
    el: Element,
  ): { ascent: number; descent: number; cap: number; ellipsis: number } => {
    const s = style(el);
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("plautus: no 2d context to measure a font");
    ctx.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const m = ctx.measureText("Hg");
    return {
      ascent: m.fontBoundingBoxAscent,
      descent: m.fontBoundingBoxDescent,
      cap: ctx.measureText("H").actualBoundingBoxAscent,
      ellipsis: ctx.measureText("…").width,
    };
  };

  // The first visible text in composed order: a shadow tree's
  // text renders in place of light children, so it comes first.
  const firstText = (el: Element): Text | null => {
    const search = (node: Element): Text | null => {
      const level: Node[] = node.shadowRoot
        ? [...node.shadowRoot.childNodes]
        : [...node.childNodes];
      for (const child of level) {
        if (isTextNode(child)) {
          if (
            child.textContent?.trim() &&
            child.parentElement &&
            visible(child.parentElement)
          )
            return child;
        } else if (isElementNode(child)) {
          const found = search(child);
          if (found) return found;
        }
      }
      return null;
    };
    return search(el);
  };

  // The baseline of the first line of text. A form control centers its
  // one line in its content box, since its value has no text node to
  // measure; other text sits `ascent` below its first line box's top.
  const baseline = (el: Element): number | null => {
    if (el.tagName === "INPUT" || el.tagName === "SELECT") {
      const s = style(el);
      const box = el.getBoundingClientRect();
      const top = box.top + num(s.borderTopWidth) + num(s.paddingTop);
      const bottom =
        box.bottom - num(s.borderBottomWidth) - num(s.paddingBottom);
      const { ascent, descent } = metrics(el);
      return (top + bottom) / 2 + (ascent - descent) / 2;
    }
    const text = firstText(el);
    if (!text?.parentElement) return null;
    const range = text.ownerDocument.createRange();
    range.selectNodeContents(text);
    const line = range.getClientRects()[0];
    if (!line) return null;
    return line.top + metrics(text.parentElement).ascent;
  };

  const clipped = (value: string): boolean =>
    value === "hidden" || value === "clip";

  // Visually hidden text (`clip`, `clip-path`) is meant to be cut, so
  // no rule counts it.
  const hiddenOnPurpose = (el: Element): boolean => {
    for (let node: Element | null = el; node; node = up(node)) {
      const s = style(node);
      if (s.clip !== "auto" || s.clipPath !== "none") return true;
    }
    return false;
  };

  // The padding box, where content may paint without overflowing.
  // Memoized per measurement, next to the style memo: ancestor
  // boxes are read once per descendant, and geometry
  // holds mid-evaluate.
  const boxCache = new WeakMap<Element, Box>();
  const paddingBox = (el: Element): Box => {
    const cached = boxCache.get(el);
    if (cached) return cached;
    const box = el.getBoundingClientRect();
    const s = style(el);
    const computed: Box = {
      left: box.left + num(s.borderLeftWidth),
      right: box.right - num(s.borderRightWidth),
      top: box.top + num(s.borderTopWidth),
      bottom: box.bottom - num(s.borderBottomWidth),
    };
    boxCache.set(el, computed);
    return computed;
  };

  // How much of `rect` the boxes that clip it leave in view, from
  // `from` up to the first fixed element, since a fixed box escapes
  // its ancestors' clipping.
  const inView = (
    rect: Box,
    from: Element | null,
  ): { width: number; height: number } => {
    let { left, right, top, bottom } = rect;
    for (
      let node = from;
      node && node !== document.documentElement;
      node = up(node)
    ) {
      const ns = style(node);
      const clipX = clipped(ns.overflowX);
      const clipY = clipped(ns.overflowY);
      const box = clipX || clipY ? paddingBox(node) : rect;
      if (clipX) {
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (clipY) {
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
      if (ns.position === "fixed") break;
    }
    return { width: right - left, height: bottom - top };
  };
  // More than a pixel each way, since a 1px box is the screen
  // reader pattern.
  const hasArea = ({ width, height }: { width: number; height: number }) =>
    width > 1 && height > 1;

  // Shown to the eye: visible, not hidden on purpose, and with some of
  // its box in view, so a closed tooltip draws no ring.
  const shown = (el: Element): boolean =>
    visible(el) &&
    !hiddenClass(el) &&
    !hiddenOnPurpose(el) &&
    hasArea(inView(el.getBoundingClientRect(), up(el)));

  // Text that is the element's own: in a text node inside it, or inside
  // its inline children. A heading or a button has it; a table, a
  // toolbar or a card only holds its text in blocks.
  const hasOwnText = (el: Element): boolean =>
    [...el.childNodes].some((node) =>
      isTextNode(node)
        ? !!node.textContent.trim()
        : isElementNode(node) &&
          style(node).display === "inline" &&
          hasOwnText(node),
    );

  const union = (rects: readonly Box[]): Box | null =>
    rects.length === 0
      ? null
      : {
          left: Math.min(...rects.map((r) => r.left)),
          right: Math.max(...rects.map((r) => r.right)),
          top: Math.min(...rects.map((r) => r.top)),
          bottom: Math.max(...rects.map((r) => r.bottom)),
        };

  // The rects of a text node's text, its edge whitespace left out, so
  // an indented source line doesn't widen its ink.
  const trimmedRects = (node: Node): DOMRect[] => {
    const text = node.textContent ?? "";
    const range = (node.ownerDocument ?? document).createRange();
    range.setStart(node, text.length - text.trimStart().length);
    range.setEnd(node, text.trimEnd().length);
    return [...range.getClientRects()];
  };

  // Every text node under an element in composed order, shadow
  // text first so slotted words count where they render.
  const textsOf = (el: Element): Text[] => {
    const native = [el, ...el.querySelectorAll("*")];
    if (!native.some((node) => node.shadowRoot)) {
      const walker = el.ownerDocument.createTreeWalker(
        el,
        NodeFilter.SHOW_TEXT,
      );
      const found: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (isTextNode(node)) found.push(node);
      }
      return found;
    }
    const out: Text[] = [];
    const visit = (node: Element): void => {
      const visitLevel = (level: readonly Node[]): void => {
        for (const child of level) {
          if (isTextNode(child)) out.push(child);
          else if (isElementNode(child)) visit(child);
        }
      };
      if (node.shadowRoot) visitLevel([...node.shadowRoot.childNodes]);
      visitLevel([...node.childNodes]);
    };
    visit(el);
    return out;
  };

  // The ink box: the union of the element's visible text, by its Range
  // rects, and its icons, by their svg boxes, since padding would hide
  // text that lines up. Null when it has neither.
  const ink = (el: Element): Box | null => {
    const rects: Box[] = [];
    for (const node of textsOf(el)) {
      const parent = node.parentElement;
      if (
        !node.textContent?.trim() ||
        !parent ||
        !visible(parent) ||
        hiddenOnPurpose(parent)
      )
        continue;
      for (const rect of trimmedRects(node))
        if (rect.width && rect.height) rects.push(rect);
    }
    const icons = all(el)
      .filter((node) => node.tagName.toLowerCase() === "svg")
      .filter((svg) => !closestUp(up(svg) ?? svg, "svg") || svg === el)
      .filter((svg) => visible(svg) && !hiddenOnPurpose(svg));
    for (const svg of icons) {
      const rect = svg.getBoundingClientRect();
      if (rect.width && rect.height) rects.push(rect);
    }
    return union(rects);
  };

  // The middle of the first line's cap height, where an icon beside the
  // text centers, since the eye centers it on capitals, not the box. An
  // element with no text measures its icons' ink.
  const capCenter = (el: Element): number | null => {
    const text = firstText(el);
    if (!text?.parentElement) {
      const box = ink(el);
      return box ? (box.top + box.bottom) / 2 : null;
    }
    const line = baseline(el);
    if (line === null) return null;
    return line - metrics(text.parentElement).cap / 2;
  };

  // Inline edges measure the ink of an element with its own text, so
  // two headings whose text lines up align whatever their padding.
  const usesInk = (el: Element, edge: RuleEdge): boolean =>
    request.ink ??
    ((edge === "inline-start" || edge === "inline-end") && hasOwnText(el));

  const edgeOf = (el: Element, edge: RuleEdge): number | null => {
    if (edge === "baseline") return baseline(el);
    if (edge === "cap-center") return capCenter(el);
    const box = usesInk(el, edge) ? ink(el) : el.getBoundingClientRect();
    if (!box) return null;
    switch (edge) {
      case "inline-start":
        return rtl(el) ? box.right : box.left;
      case "inline-end":
        return rtl(el) ? box.left : box.right;
      case "top":
        return box.top;
      case "bottom":
        return box.bottom;
      case "center-x":
        return (box.left + box.right) / 2;
      case "center-y":
        return (box.top + box.bottom) / 2;
    }
  };

  // Each line of an element's own text, as line boxes: a line-height
  // smaller than the font's content area is not overflow. The line box
  // is centered on the text's rect, which the browser snaps to whole
  // pixels, so its block edges are good to about 1px.
  const ownLines = (el: Element): Box[] => {
    const lineHeight = num(style(el).lineHeight);
    const lines: Box[] = [];
    for (const node of el.childNodes) {
      if (!isTextNode(node) || !node.textContent.trim()) continue;
      for (const rect of trimmedRects(node)) {
        if (!rect.width) continue;
        const half =
          lineHeight && lineHeight < rect.height
            ? lineHeight / 2
            : rect.height / 2;
        const middle = rect.top + rect.height / 2;
        lines.push({
          left: rect.left,
          right: rect.right,
          top: middle - half,
          bottom: middle + half,
        });
      }
    }
    return lines;
  };

  // The text a truncated element shows, and the text it hides, so a
  // cut inside a number, which would misread it, is named.
  const splitAtCut = (el: Element): { shown: string; hidden: string } => {
    const s = style(el);
    const padding = paddingBox(el);
    const left = padding.left + num(s.paddingLeft);
    const right = padding.right - num(s.paddingRight);
    const fromRight = rtl(el);
    const room = metrics(el).ellipsis;
    const fits = (rect: DOMRect): boolean =>
      fromRight
        ? rect.left >= left + room - tolerance
        : rect.right <= right - room + tolerance;
    // The ellipsis hides an atomic inline (an inline-block) whole, so
    // its text shows only when all of it fits.
    const atomFits = (node: Node): boolean => {
      let atom: Element | null = null;
      for (
        let p: Element | null = node.parentElement;
        p && p !== el;
        p = up(p)
      ) {
        if (style(p).display.startsWith("inline-")) atom = p;
      }
      return atom ? fits(atom.getBoundingClientRect()) : true;
    };
    const segments = textsOf(el).map((node) => ({
      node,
      text: node.textContent ?? "",
      whole: atomFits(node),
    }));
    const total = segments.reduce(
      (sum, segment) => sum + segment.text.length,
      0,
    );
    if (total === 0) return { shown: "", hidden: "" };
    // One line: per-character fits declines monotonically, so a
    // binary search finds the cut in logarithmic probes. More
    // lines keep the per-character walk below.
    let lines = 0;
    const first = segments[0];
    const last = segments[segments.length - 1];
    if (first && last) {
      const joined = el.ownerDocument.createRange();
      joined.setStart(first.node, 0);
      joined.setEnd(last.node, last.text.length);
      lines = joined.getClientRects().length;
    }
    if (lines === 1) {
      let blocked = false;
      const marked = segments.map((segment) => {
        const entry = { ...segment, blocked: blocked || !segment.whole };
        blocked = entry.blocked;
        return entry;
      });
      const probe = el.ownerDocument.createRange();
      const prefixShown = (index: number): boolean => {
        let at = index;
        for (const segment of marked) {
          if (at < segment.text.length) {
            if (segment.blocked) return false;
            probe.setStart(segment.node, at);
            probe.setEnd(segment.node, at + 1);
            const rect = probe.getBoundingClientRect();
            return fits(rect) || !rect.width;
          }
          at -= segment.text.length;
        }
        return true;
      };
      let lo = 0;
      let hi = total;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (prefixShown(mid)) lo = mid + 1;
        else hi = mid;
      }
      let shown = "";
      let hidden = "";
      let remaining = lo;
      for (const segment of segments) {
        const take = Math.max(0, Math.min(remaining, segment.text.length));
        shown += segment.text.slice(0, take);
        hidden += segment.text.slice(take);
        remaining -= take;
      }
      return { shown, hidden };
    }
    const range = el.ownerDocument.createRange();
    let before = "";
    let after = "";
    for (const { node, text, whole } of segments) {
      for (let i = 0; i < text.length; i++) {
        if (after) {
          after += text[i];
          continue;
        }
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect();
        if (whole && (fits(rect) || !rect.width)) before += text[i];
        else after += text[i];
      }
    }
    return { shown: before, hidden: after };
  };

  // The full text is in a title, an aria-label, or text the element or
  // an ancestor points to (a tooltip through aria-describedby). A
  // tooltip trigger opens its tooltip on hover or focus, so its text
  // needs no hover here.
  const fullTextAvailable = (el: Element, full: string): boolean => {
    if (
      request.tooltipTriggers !== "" &&
      closestUp(el, request.tooltipTriggers)
    )
      return true;
    const holds = (node: Element, name: string): boolean =>
      name.startsWith("aria-") && name.endsWith("by")
        ? (node.getAttribute(name)?.split(/\s+/) ?? []).some(
            (id) =>
              !!id &&
              !!document.getElementById(id)?.textContent?.includes(full),
          )
        : !!node.getAttribute(name)?.includes(full);
    const names = [
      "title",
      "aria-label",
      "aria-describedby",
      "aria-labelledby",
    ];
    for (let node: Element | null = el; node; node = up(node)) {
      const at = node;
      if (names.some((name) => holds(at, name))) return true;
    }
    return false;
  };

  const problem = (at: string, kind: string, message: string): RuleProblem => ({
    kind,
    path: at,
    message,
  });

  const checkAligned = (): RuleResult => {
    const edge = request.edge ?? "inline-start";
    const problems: RuleProblem[] = [];
    const measured: { el: Element; value: number }[] = [];
    for (const el of roots) {
      const value = edgeOf(el, edge);
      if (value !== null) {
        measured.push({ el, value });
        continue;
      }
      const what =
        edge === "baseline"
          ? "no text for a baseline"
          : "no text or icon to measure";
      problems.push(problem(path(el), "no text", `${path(el)}: ${what}`));
    }
    // The reference is the value most others share, so the outlier is
    // named, not the group it breaks from.
    const near = (a: number, b: number): boolean =>
      Math.abs(a - b) <= tolerance;
    const reference = measured
      .map((v) => ({
        ...v,
        shared: measured.filter((w) => near(v.value, w.value)).length,
      }))
      .sort((a, b) => b.shared - a.shared)[0];
    for (const { el, value } of reference ? measured : []) {
      if (!reference || near(value, reference.value)) continue;
      problems.push(
        problem(
          path(el),
          `off ${edge}`,
          `${path(el)}: ${edge} at ${px(value)}, ${px(value - reference.value)} from ${path(reference.el)} at ${px(reference.value)}`,
        ),
      );
    }
    return {
      checked: measured.length,
      problems,
      summary: `elements with a ${edge} edge`,
      hover: [],
    };
  };

  const checkPitch = (): RuleResult => {
    const grid = request.grid ?? 4;
    const skip = request.skip ?? "";
    // Only rows in the flow of the list: frozen rows stick in place,
    // and a spacer row, a virtual list's padding or a selection overlay
    // shows no content of its own.
    const content = "svg, img, canvas, input, select, textarea, button";
    const rows = roots.filter(
      (el) =>
        !(skip && el.matches(skip)) &&
        !/sticky|fixed/.test(style(el).position) &&
        !closestUp(el, "[aria-hidden=true]") &&
        visible(el) &&
        (textsOf(el).some((node) => !!node.textContent?.trim()) ||
          inside(el).some((node) => node.matches(content))),
    );
    const tops = rows.map((el) => ({
      el,
      top: el.getBoundingClientRect().top,
    }));
    // Each pitch is named by its upper row, since that row's height or
    // margin is what sets it.
    const pitches = tops.slice(1).map((row, i) => ({
      el: tops[i]?.el ?? row.el,
      pitch: row.top - (tops[i]?.top ?? row.top),
    }));
    const first = pitches[0]?.pitch ?? 0;
    const problems: RuleProblem[] = [];
    for (const { el, pitch } of pitches) {
      if (Math.abs(pitch - first) > tolerance)
        problems.push(
          problem(
            path(el),
            "uneven pitch",
            `${path(el)}: next row ${px(pitch)} below, the first pitch is ${px(first)}`,
          ),
        );
    }
    const offGrid = Math.abs(first - Math.round(first / grid) * grid);
    const top = rows[0];
    if (top && pitches.length && offGrid > tolerance)
      problems.unshift(
        problem(
          path(top),
          "off grid",
          `${path(top)}: pitch ${px(first)} is not a multiple of ${grid}px`,
        ),
      );
    return {
      checked: pitches.length,
      problems,
      summary: `pitches in ${rows.length} rows (${roots.length - rows.length} skipped)`,
      hover: [],
    };
  };

  // The element that truncates `el`'s text with an ellipsis on purpose:
  // the element itself or the block that holds it. An inline-block sits
  // on that block's line, so the ellipsis hides it too.
  const truncatorOf = (el: Element): Element | null => {
    for (let node: Element | null = el; node; node = up(node)) {
      const ns = style(node);
      if (ns.textOverflow === "ellipsis" && ns.overflowX !== "visible")
        return node;
      if (!ns.display.startsWith("inline")) return null;
    }
    return null;
  };

  // The canvas turns any color the page paints into sRGB bytes, so
  // oklch and color() need no parser here; a transparent one reads
  // back alpha 0.
  type Color = [number, number, number, number];
  let swatch: CanvasRenderingContext2D | null = null;
  const parsed = new Map<string, Color>();
  const parse = (value: string): Color => {
    const cached = parsed.get(value);
    if (cached) return cached;
    swatch ??= document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    const ctx = swatch;
    if (!ctx) throw new Error("plautus: no 2d context to read a color");
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    let opacity = (data[3] ?? 0) / 255;
    // The bitmap rounds alpha to 1/255 steps, so an rgba() fillStyle
    // gives the exact one.
    const exact = /^rgba\(.*,\s*([0-9.]+)\)$/.exec(String(ctx.fillStyle));
    if (exact && opacity > 0) opacity = Number(exact[1]);
    const color: Color = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, opacity];
    parsed.set(value, color);
    return color;
  };
  // An rgb() keeps its fractions, which the canvas would round.
  const rgbOf = (value: string): string => {
    if (/^rgba?\(/.test(value)) return value;
    const [r, g, b, a] = parse(value);
    return a < 1 ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
  };

  // Text against the background a reader sees: the element's own and
  // its ancestors' background colors composited down to the first
  // opaque one, or the white canvas. A background image on the way
  // leaves the contrast unknown, which is a finding, since a pass
  // would claim what wasn't measured.
  const checkContrast = (): RuleResult => {
    const over = (top: Color, below: Color): Color => [
      top[0] * top[3] + below[0] * (1 - top[3]),
      top[1] * top[3] + below[1] * (1 - top[3]),
      top[2] * top[3] + below[2] * (1 - top[3]),
      1,
    ];
    const luminance = (color: Color): number => {
      const [r = 0, g = 0, b = 0] = [color[0], color[1], color[2]].map(
        (component) => {
          const x = component / 255;
          return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const hex = (color: Color): string =>
      `#${[color[0], color[1], color[2]]
        .map((c) => Math.round(c).toString(16).padStart(2, "0"))
        .join("")}`;
    const backdrop = (el: Element): Color | null => {
      const layers: Color[] = [];
      for (let node: Element | null = el; node; node = up(node)) {
        const s = style(node);
        if (s.backgroundImage !== "none") return null;
        const layer = parse(s.backgroundColor);
        if (layer[3] > 0) layers.push(layer);
        if (layer[3] >= 1) break;
      }
      let base: Color = [255, 255, 255, 1];
      for (const layer of layers.reverse()) base = over(layer, base);
      return base;
    };
    // WCAG 1.4.3 exempts text in an inactive control. The nearest control
    // decides, since a disabled fieldset leaves its links and its first
    // legend's controls active.
    const inactive = (el: Element): boolean =>
      !!closestUp(el, "[aria-disabled=true]") ||
      !!closestUp(
        el,
        "a[href], button, select, textarea, fieldset, :disabled",
      )?.matches(":disabled");
    const problems: RuleProblem[] = [];
    let checked = 0;
    let exempt = 0;
    for (const el of roots.flatMap((root) => all(root))) {
      if (el.closest("svg") || skipped(el)) continue;
      const own = union(ownLines(el));
      if (!own || !hasArea(inView(own, el))) continue;
      const labeled = el.closest("label")?.control;
      if (inactive(el) || (labeled && inactive(labeled))) {
        exempt++;
        continue;
      }
      checked++;
      const s = style(el);
      const size = num(s.fontSize);
      const weight = num(s.fontWeight) || 400;
      const large = weight >= 700 ? size >= 18.66 : size >= 24;
      const least = request.minRatio ?? (large ? 3 : 4.5);
      const text = JSON.stringify(
        (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
      );
      const bg = backdrop(el);
      if (bg === null) {
        problems.push(
          problem(
            path(el),
            "unknown contrast",
            `${path(el)}: ${text} sits on a background image, so its contrast is unknown`,
          ),
        );
        continue;
      }
      const ink = over(parse(s.color), bg);
      const [high = 0, low = 0] = [luminance(ink), luminance(bg)].sort(
        (a, b) => b - a,
      );
      const ratio = (high + 0.05) / (low + 0.05);
      if (ratio < least)
        problems.push(
          problem(
            path(el),
            "low contrast",
            `${path(el)}: ${text} ${hex(ink)} on ${hex(bg)} at ${ratio.toFixed(2)}:1, under ${least}:1`,
          ),
        );
    }
    return {
      checked,
      problems,
      summary: exempt
        ? `text elements (${exempt} disabled skipped)`
        : "text elements",
      hover: [],
    };
  };

  // Numbers that line up in a column or change in place: a table cell
  // whose text is a number, a timer, an `<output>`, a status that is a
  // number, and what `include` names. Each fails when its font draws
  // the ten digits at different widths and neither
  // `font-variant-numeric: tabular-nums` nor the `tnum` feature evens
  // them out, since its digits then don't line up by place value and
  // its width jitters as it changes. A canvas measures the digits in
  // the computed font, so the page isn't touched.
  const checkTabular = (): RuleResult => {
    // Digits with separators, a sign, a currency or unit sign, or a
    // percent (`$1,204.50`, `-12.5%`, `(300)`, `4.2 GB`), so a cell of
    // amounts counts and a cell of words with a number in it doesn't.
    const NUMBER =
      /^[(+\-−±]?\p{Sc}?\s?[+\-−]?\d[\d\s.,'’]*(?:%|‰|\p{Sc}|[\p{L}°µ/²³]{1,4})?\)?$/u;
    const ANY = "[role=timer], output";
    const CELLS = "td, th, [role=cell], [role=gridcell], [role=status]";
    const include = request.include ?? "";
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("plautus: no 2d context to measure a font");
    const measured = new Map<string, number[]>();
    const digitWidths = (font: string): number[] => {
      const cached = measured.get(font);
      if (cached) return cached;
      ctx.font = font;
      const widths = [..."0123456789"].map((d) => ctx.measureText(d).width);
      measured.set(font, widths);
      return widths;
    };
    const tabular = (s: CSSStyleDeclaration): boolean =>
      /\btabular-nums\b/.test(s.fontVariantNumeric) ||
      /["']tnum["'](?!\s+(?:0|off)\b)/.test(s.fontFeatureSettings);
    const problems: RuleProblem[] = [];
    const seen = new Set<Text>();
    let checked = 0;
    for (const el of roots.flatMap((root) => all(root))) {
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!/\d/.test(text)) continue;
      const scoped =
        (include !== "" && el.matches(include)) ||
        el.matches(ANY) ||
        (el.matches(CELLS) && NUMBER.test(text));
      if (!scoped || skipped(el) || !shown(el)) continue;
      // A number in an output in a cell is one number, so it
      // counts once.
      const first = firstText(el);
      if (!first?.parentElement || seen.has(first)) continue;
      seen.add(first);
      checked++;
      const s = style(first.parentElement);
      if (tabular(s)) continue;
      const widths = digitWidths(
        `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`,
      );
      const widest = Math.max(...widths);
      const narrowest = Math.min(...widths);
      if (widest - narrowest < 0.01) continue;
      const at = path(el);
      const quoted = JSON.stringify(text.slice(0, 40));
      problems.push(
        problem(
          at,
          "proportional digits",
          `${at}: ${quoted} at ${s.fontSize} draws its digits ${px(narrowest)} (${widths.indexOf(narrowest)}) to ${px(widest)} (${widths.indexOf(widest)}) wide, without tabular-nums`,
        ),
      );
    }
    return { checked, problems, summary: "numbers", hover: [] };
  };

  // A line of text with what the eye reads of it: from the top of its
  // capitals to its baseline, since its rect also holds the room for
  // accents and descenders.
  interface TextLine {
    readonly node: Text;
    readonly el: Element;
    readonly rect: Box;
    readonly top: number;
    readonly base: number;
  }

  // What the ancestors that clip or scroll leave of a rect, or null, so
  // text scrolled out of its box isn't read as drawn.
  const drawnPart = (rect: Box, from: Element): Box | null => {
    let { left, right, top, bottom } = rect;
    for (
      let node: Element | null = from;
      node && !isPage(node);
      node = up(node)
    ) {
      const ns = style(node);
      if (ns.overflowX !== "visible" || ns.overflowY !== "visible") {
        const box = paddingBox(node);
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
      if (ns.position === "fixed") break;
    }
    return right - left > 1 && bottom - top > 1
      ? { left, right, top, bottom }
      : null;
  };

  const fonts = new Map<string, ReturnType<typeof metrics>>();
  const fontOf = (el: Element): ReturnType<typeof metrics> => {
    const s = style(el);
    const key = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const font = fonts.get(key) ?? metrics(el);
    fonts.set(key, font);
    return font;
  };

  const linesOf = (node: Text): TextLine[] => {
    const el = node.parentElement;
    if (!el || !node.textContent?.trim()) return [];
    if (el.closest("svg") || skipped(el)) return [];
    const { ascent, cap } = fontOf(el);
    return trimmedRects(node).flatMap((rect) => {
      const part = rect.width > 0 ? drawnPart(rect, el) : null;
      const base = rect.top + ascent;
      return part ? [{ node, el, rect: part, top: base - cap, base }] : [];
    });
  };

  const textNodes = (): Text[] => [
    ...new Set(
      roots.flatMap((root) =>
        all(root).flatMap((el) => [...el.childNodes].filter(isTextNode)),
      ),
    ),
  ];
  const quote = (text: string): string =>
    JSON.stringify(text.replace(/\s+/g, " ").trim().slice(0, 40));

  // An icon and its label read as one thing when they share a line and
  // a middle. The middle may be the capitals', the line's, the whole
  // label's or the control's, since each is a way to center on purpose;
  // an icon off all four is off by mistake.
  const checkIcons = (): RuleResult => {
    const ICON = 32;
    // Capitals and line boxes center up to a pixel and a half apart, so
    // a one-pixel miss passes.
    const slack = Math.max(tolerance, 1.5);
    const BUTTONS = "button, a, summary, [role=button], [role=tab]";
    const LABELED = `${BUTTONS}, th, td, label, li, [role=option], [role^=menuitem], [role=columnheader]`;
    const problems: RuleProblem[] = [];
    const isIcon = (el: Element): boolean => {
      if (!/^(svg|img)$/i.test(el.tagName) || up(el)?.closest("svg"))
        return false;
      const box = el.getBoundingClientRect();
      return hasArea(box) && box.width <= ICON && box.height <= ICON;
    };
    const linesIn = (el: Element): TextLine[] => textsOf(el).flatMap(linesOf);
    const middle = (box: Box): number => (box.top + box.bottom) / 2;
    let checked = 0;
    const scope = roots.flatMap((root) => all(root));
    for (const icon of new Set(scope.filter(isIcon))) {
      const parent = up(icon);
      const box = icon.getBoundingClientRect();
      if (!parent || !shown(icon) || !drawnPart(box, parent)) continue;
      const control = closestUp(parent, LABELED);
      const frame = control?.getBoundingClientRect();
      const mid = middle(box);
      const report = (off: number, of: string, kind = "off center"): void => {
        problems.push(
          problem(
            path(icon),
            kind,
            `${path(icon)}: ${px(Math.abs(off))} ${off > 0 ? "below" : "above"} the middle of ${of}`,
          ),
        );
      };
      const inFrame =
        frame !== undefined &&
        frame.height <= ICON * 2.5 &&
        Math.abs(mid - middle(frame)) <= slack;
      let owner: Element | null = parent;
      let lines = linesIn(owner);
      while (
        lines.length === 0 &&
        owner &&
        owner !== control &&
        !isPage(owner)
      ) {
        owner = up(owner);
        lines = owner ? linesIn(owner) : [];
      }
      if (lines.length === 0) {
        if (!control?.matches(BUTTONS) || !frame) continue;
        if (inside(control).filter(isIcon).length !== 1) continue;
        if (frame.height > ICON * 2.5) continue;
        checked++;
        if (!inFrame) report(mid - middle(frame), path(control));
        continue;
      }
      const apart = (line: TextLine): number =>
        Math.max(0, line.rect.left - box.right, box.left - line.rect.right);
      const beside = lines
        .filter(({ rect }) => mid > rect.top && mid < rect.bottom)
        .sort((a, b) => apart(a) - apart(b))[0];
      if (beside) {
        const labeled = !!control && containsUp(control, beside.el);
        if (!labeled && apart(beside) > 24) continue;
        if (box.height > (beside.base - beside.top) * 3) continue;
        checked++;
        const label = union(
          lines.filter((line) => line.node === beside.node).map((l) => l.rect),
        );
        const centers = [
          (beside.top + beside.base) / 2,
          middle(beside.rect),
          ...(label ? [middle(label)] : []),
        ];
        const off = mid - (centers[0] ?? mid);
        if (inFrame || centers.some((c) => Math.abs(mid - c) <= slack))
          continue;
        report(off, quote(beside.node.textContent ?? ""));
        continue;
      }
      // Only an inline icon can wrap away from its label; one laid out
      // above it, as a block or a flex item, is there on purpose.
      const near = lines.sort(
        (a, b) =>
          Math.abs(middle(a.rect) - mid) - Math.abs(middle(b.rect) - mid),
      )[0];
      if (!near || !owner?.matches(LABELED)) continue;
      if (!style(icon).display.startsWith("inline")) continue;
      checked++;
      const off = mid - middle(near.rect);
      if (Math.abs(off) < (near.rect.bottom - near.rect.top) * 1.75)
        report(off, quote(near.node.textContent ?? ""), "wrapped away");
    }
    checked += checkDrawnIcons(scope, problems);
    return { checked, problems, summary: "icons", hover: [] };
  };

  // An icon drawn by ::before or ::after has no box to read, so the
  // one that wrapped is found by what its label does without it: it
  // loses a line. The attribute and the sheet are gone before the page
  // draws again.
  const checkDrawnIcons = (
    scope: readonly Element[],
    problems: RuleProblem[],
  ): number => {
    const OFF = "data-plautus-off";
    let checked = 0;
    const wrapped: { el: Element; which: string; line: TextLine }[] = [];
    for (const el of new Set(scope)) {
      if (el.ownerDocument !== document || el.getRootNode() !== document)
        continue;
      for (const which of ["before", "after"]) {
        const s = style(el, `::${which}`);
        if (s.content !== '""' || !s.display.startsWith("inline")) continue;
        const line = [...el.childNodes]
          .filter(isTextNode)
          .flatMap(linesOf)
          .at(which === "after" ? -1 : 0);
        if (!line || !shown(el)) continue;
        checked++;
        const box = paddingBox(el);
        const es = style(el);
        const room =
          box.bottom - box.top - num(es.paddingTop) - num(es.paddingBottom);
        if (room > (line.rect.bottom - line.rect.top) * 1.5)
          wrapped.push({ el, which, line });
      }
    }
    if (wrapped.length === 0) return checked;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      `[${OFF}=before]::before, [${OFF}=after]::after { display: none !important }`,
    );
    document.adoptedStyleSheets.push(sheet);
    try {
      for (const { el, which, line } of wrapped) {
        const read = (): { height: number; top: number } => {
          const box = el.getBoundingClientRect();
          const first = trimmedRects(line.node)[0];
          return { height: box.height, top: (first?.top ?? 0) - box.top };
        };
        const before = read();
        el.setAttribute(OFF, which);
        const after = read();
        el.removeAttribute(OFF);
        const lost = Math.max(
          before.height - after.height,
          Math.abs(before.top - after.top) * 2,
        );
        if (lost < (line.rect.bottom - line.rect.top) * 0.75) continue;
        problems.push(
          problem(
            path(el),
            "wrapped away",
            `${path(el)}: its ::${which} icon is on a line of its own, away from ${quote(line.node.textContent ?? "")}`,
          ),
        );
      }
    } finally {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        (one) => one !== sheet,
      );
    }
    return checked;
  };

  // Tokens over LONGEST are skipped because a URL or a hash has to break
  // somewhere, as code does.
  const checkBreaks = (): RuleResult => {
    const LONGEST = 24;
    const SHORT_LABEL = 32;
    // Scripts written without spaces break between any two letters.
    const UNSPACED =
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
    const problems: RuleProblem[] = [];
    let checked = 0;
    for (const node of textNodes()) {
      const lines = linesOf(node);
      const first = lines[0];
      if (!first) continue;
      checked++;
      const { el } = first;
      const text = node.textContent ?? "";
      const wraps = lines.some(
        (line) => line.rect.top >= first.rect.bottom - 1,
      );
      if (!wraps || closestUp(el, "pre, code, kbd, samp")) continue;
      const range = node.ownerDocument.createRange();
      const topAt = (index: number): number => {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        return range.getBoundingClientRect().top;
      };
      let broken = false;
      for (const match of text.matchAll(/\S+/g)) {
        const [word] = match;
        if (word.length < 4 || word.length > LONGEST) continue;
        if (UNSPACED.test(word) || /[\u00ad\u200b]/.test(word)) continue;
        const half = (first.rect.bottom - first.rect.top) / 2;
        const top = topAt(match.index);
        if (topAt(match.index + word.length - 1) - top < half) continue;
        let cut = 1;
        while (topAt(match.index + cut) - top < half) cut++;
        // Digits are excluded because `well-known` may break after its
        // hyphen in a sentence, but `INV-1042` may not.
        const joint = /[-/–—]/.test(word[cut - 1] ?? "") && !/\d/.test(word);
        const hyphenated = style(el).hyphens === "auto";
        if (hyphenated || (joint && text.trim() !== word)) continue;
        broken = true;
        problems.push(
          problem(
            path(el),
            "breaks a word",
            `${path(el)}: ${quote(word)} breaks after ${quote(word.slice(0, cut))}`,
          ),
        );
      }
      const button = closestUp(
        el,
        "button, summary, [role=button], [role=tab]",
      );
      const label = (button?.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!button || broken || label.length > SHORT_LABEL) continue;
      // A column header wraps on purpose, to keep its column narrow.
      if (closestUp(button, "th, [role=columnheader]")) continue;
      problems.push(
        problem(
          path(button),
          "label wraps",
          `${path(button)}: ${quote(label)} takes more than one line`,
        ),
      );
    }
    return { checked, problems, summary: "texts", hover: [] };
  };

  // Two texts drawn over each other. Only within one layer, since a
  // menu, a sticky header or a dialog covers what's under it on purpose.
  const checkCollide = (): RuleResult => {
    const layerOf = (el: Element): Element | null => {
      for (let node: Element | null = el; node; node = up(node)) {
        if (/absolute|fixed|sticky/.test(style(node).position)) return node;
      }
      return null;
    };
    const lines = textNodes()
      .flatMap(linesOf)
      .sort((a, b) => a.top - b.top);
    const problems: RuleProblem[] = [];
    const seen = new Set<string>();
    for (const [at, line] of lines.entries()) {
      for (let next = at + 1; next < lines.length; next++) {
        const other = lines[next];
        if (!other || other.top >= line.base) break;
        if (other.node === line.node) continue;
        const height = Math.min(line.base, other.base) - other.top;
        const width =
          Math.min(line.rect.right, other.rect.right) -
          Math.max(line.rect.left, other.rect.left);
        if (width <= 2 || height <= 1) continue;
        if (layerOf(line.el) !== layerOf(other.el)) continue;
        const key = `${path(line.el)}|${path(other.el)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        problems.push(
          problem(
            path(other.el),
            "text over text",
            `${path(other.el)}: ${quote(other.node.textContent ?? "")} is drawn over ${quote(line.node.textContent ?? "")}, ${px(width)} x ${px(height)} of it`,
          ),
        );
      }
    }
    return { checked: lines.length, problems, summary: "lines", hover: [] };
  };

  // Neighbors that miss a shared edge or gap by a few pixels. A bigger
  // difference reads as a choice, so only a near miss is a finding, and
  // only against a majority: with two against two, nothing says which
  // pair is right.
  const checkNearly = (): RuleResult => {
    const least = Math.max(tolerance, 0.9);
    const NEAR = 6.5;
    const problems: RuleProblem[] = [];
    let checked = 0;
    const majority = (values: readonly number[]): number | null => {
      const found = values
        .map((value) => ({
          value,
          shared: values.filter((v) => Math.abs(v - value) < least).length,
        }))
        .sort((a, b) => b.shared - a.shared)[0];
      return found && found.shared >= 2 && found.shared * 2 > values.length
        ? found.value
        : null;
    };
    const missed = (value: number, shared: number): boolean => {
      const off = Math.abs(value - shared);
      return off >= least && off <= NEAR;
    };
    for (const parent of new Set(roots.flatMap((root) => all(root)))) {
      if (composedChildren(parent).length < 3 || parent.closest("svg"))
        continue;
      const items = composedChildren(parent)
        .filter((el) => {
          const s = style(el);
          return (
            !/absolute|fixed/.test(s.position) &&
            !/^(inline|contents|none|table-)/.test(s.display) &&
            shown(el)
          );
        })
        .map((el) => ({ el, box: el.getBoundingClientRect() }));
      if (items.length < 3) continue;
      const follows = (start: "left" | "top", end: "right" | "bottom") =>
        items.every(({ box }, i) => {
          const before = items[i - 1]?.box;
          return !before || box[start] >= before[end] - 1;
        });
      const column = follows("top", "bottom");
      const row =
        follows("left", "right") ||
        [...items].reverse().every(({ box }, i, list) => {
          const before = list[i - 1]?.box;
          return !before || box.left >= before.right - 1;
        });
      if (column === row) continue;
      checked++;
      const edges: [string, (box: DOMRect) => number][] = column
        ? [
            ["left edge", (box) => box.left],
            ["right edge", (box) => box.right],
            ["center", (box) => (box.left + box.right) / 2],
          ]
        : [
            ["middle", (box) => (box.top + box.bottom) / 2],
            ["top", (box) => box.top],
            ["bottom", (box) => box.bottom],
          ];
      const read = edges.map(([name, of]) => ({
        name,
        values: items.map(({ box }) => of(box)),
      }));
      const spread = (values: readonly number[]): number =>
        Math.max(...values) - Math.min(...values);
      const lines = row ? items.map(({ el }) => baseline(el)) : [];
      const known = lines.filter((line) => line !== null);
      const onBaseline =
        known.length === items.length && row && spread(known) < least;
      const held = onBaseline || read.some((e) => spread(e.values) < least);
      const off = held
        ? undefined
        : read
            .map((e) => ({ ...e, shared: majority(e.values) }))
            .find((e) => e.shared !== null);
      for (const [i, { el }] of items.entries()) {
        const value = off?.values[i];
        const line = off?.shared;
        if (value === undefined || typeof line !== "number") break;
        if (!missed(value, line)) continue;
        problems.push(
          problem(
            path(el),
            "almost aligned",
            `${path(el)}: its ${off?.name} is ${px(Math.abs(value - line))} off the ${off?.name} its neighbors share`,
          ),
        );
      }
      // Gaps compare only between items of one kind, since a heading or
      // a hint is often set closer or further on purpose.
      const tags = items.map(({ el }) => el.tagName);
      const gaps = items.slice(1).flatMap(({ el, box }, i) => {
        const before = items[i];
        if (!before || before.el.tagName !== el.tagName) return [];
        if (tags.filter((tag) => tag === el.tagName).length < 3) return [];
        const gap = column
          ? box.top - before.box.bottom
          : Math.max(box.left - before.box.right, before.box.left - box.right);
        return [{ el, gap }];
      });
      const shared = majority(gaps.map(({ gap }) => gap));
      for (const { el, gap } of shared === null ? [] : gaps) {
        if (!missed(gap, shared ?? gap)) continue;
        problems.push(
          problem(
            path(el),
            "almost even",
            `${path(el)}: ${px(gap)} from the one before it, where the others are ${px(shared ?? gap)} apart`,
          ),
        );
      }
    }
    return { checked, problems, summary: "rows and columns", hover: [] };
  };

  // Layout shift as Core Web Vitals scores it: the `layout-shift`
  // entries since the navigation, or since the last one an earlier
  // hold read, less those within 500 ms of input, grouped into
  // session windows of at most 5 s with gaps under 1 s; the largest
  // window's sum is the score. The mark is that last entry's time,
  // not the clock's, so a frozen clock can't move it.
  const checkShift = async (): Promise<RuleResult> => {
    const supported: readonly string[] =
      typeof PerformanceObserver === "function"
        ? (PerformanceObserver.supportedEntryTypes ?? [])
        : [];
    if (!supported.includes("layout-shift"))
      throw new Error(
        'plautus: this browser has no Layout Instability API (PerformanceObserver.supportedEntryTypes lacks "layout-shift"), so it can\'t measure layout shift: hold shift on Chromium',
      );
    const MARK = Symbol.for("plautus.shift");
    const marked: unknown = Reflect.get(window, MARK);
    const since = typeof marked === "number" ? marked : -1;
    const entries: PerformanceEntry[] = [];
    const observer = new PerformanceObserver((list) => {
      entries.push(...list.getEntries());
    });
    observer.observe({ type: "layout-shift", buffered: true });
    // Raced with a timer, since a page's frames can stop.
    const keptTimeout = keep("setTimeout");
    const tick = (): Promise<void> =>
      Promise.race([
        nextFrame(),
        new Promise<void>((done) => {
          const next = (): void => done();
          if (typeof keptTimeout === "function")
            Reflect.apply(keptTimeout, undefined, [next, 100]);
          else setTimeout(next, 100);
        }),
      ]);
    // Two frames in a row with no new entry, so a shift the last
    // frame drew is in; a page that never stops shifting is read
    // after about 2 s of frames.
    let seen = -1;
    let quiet = 0;
    for (let frames = 0; quiet < 2 && frames < 120; frames++) {
      await tick();
      entries.push(...observer.takeRecords());
      quiet = entries.length === seen ? quiet + 1 : 0;
      seen = entries.length;
    }
    entries.push(...observer.takeRecords());
    observer.disconnect();
    const num = (from: unknown, key: string): number => {
      const value: unknown = Reflect.get(Object(from), key);
      return typeof value === "number" ? value : 0;
    };
    const counted = entries
      .filter(
        (entry) =>
          entry.startTime > since &&
          Reflect.get(entry, "hadRecentInput") !== true,
      )
      .toSorted((a, b) => a.startTime - b.startTime);
    if (request.peek !== true)
      Reflect.set(
        window,
        MARK,
        entries.reduce((last, entry) => Math.max(last, entry.startTime), since),
      );
    let best: PerformanceEntry[] = [];
    let bestScore = 0;
    let current: PerformanceEntry[] = [];
    let currentScore = 0;
    for (const entry of counted) {
      const first = current[0];
      const last = current.at(-1);
      if (
        first &&
        last &&
        entry.startTime - last.startTime < 1000 &&
        entry.startTime - first.startTime < 5000
      ) {
        current.push(entry);
        currentScore += num(entry, "value");
      } else {
        current = [entry];
        currentScore = num(entry, "value");
      }
      if (currentScore > bestScore) {
        bestScore = currentScore;
        best = [...current];
      }
    }
    const score = Math.round(bestScore * 10_000) / 10_000;
    const summary =
      counted.length === 0
        ? "layout shifts"
        : `layout shifts, ${score} the largest window`;
    const maxShift = request.maxShift ?? 0.1;
    if (bestScore <= maxShift)
      return {
        checked: counted.length,
        problems: [],
        summary,
        hover: [],
        score,
      };
    // Each element's first place in the window and its last, so two
    // shifts that move it read as one move.
    const moves = new Map<
      Element,
      { from: DOMRectReadOnly; to: DOMRectReadOnly }
    >();
    for (const entry of best) {
      const sources: unknown = Reflect.get(entry, "sources");
      if (!Array.isArray(sources)) continue;
      for (const source of sources) {
        const node: unknown = Reflect.get(Object(source), "node");
        const from: unknown = Reflect.get(Object(source), "previousRect");
        const to: unknown = Reflect.get(Object(source), "currentRect");
        if (
          !(node instanceof Node) ||
          !(from instanceof DOMRectReadOnly) ||
          !(to instanceof DOMRectReadOnly)
        )
          continue;
        const el = isElementNode(node) ? node : node.parentElement;
        if (!el) continue;
        const was = moves.get(el);
        moves.set(el, { from: was?.from ?? from, to });
      }
    }
    const far = (move: { from: DOMRectReadOnly; to: DOMRectReadOnly }) =>
      Math.hypot(move.to.x - move.from.x, move.to.y - move.from.y);
    const ranked = [...moves].toSorted(([, a], [, b]) => far(b) - far(a));
    const firstAt = Math.round(best[0]?.startTime ?? 0);
    const lastAt = Math.round(best.at(-1)?.startTime ?? 0);
    const when =
      best.length === 1
        ? `one shift at ${firstAt} ms`
        : `${best.length} shifts from ${firstAt} ms to ${lastAt} ms`;
    const problems: RuleProblem[] = [
      problem(
        "page",
        "layout shift",
        `page: layout shift ${score} past ${maxShift}, its largest window ${when} after navigation, moving ${ranked.length === 1 ? "1 element" : `${ranked.length} elements`}`,
      ),
    ];
    for (const [el, { from, to }] of ranked.slice(0, 5)) {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const ways = [
        Math.abs(dx) > tolerance
          ? `${px(Math.abs(dx))} ${dx > 0 ? "right" : "left"}`
          : "",
        Math.abs(dy) > tolerance
          ? `${px(Math.abs(dy))} ${dy > 0 ? "down" : "up"}`
          : "",
      ].filter(Boolean);
      const at = path(el);
      problems.push(
        problem(
          at,
          "shifted",
          `${at}: moved ${ways.length > 0 ? ways.join(" and ") : "and came back"}, from (${px(from.x)}, ${px(from.y)}) to (${px(to.x)}, ${px(to.y)})`,
        ),
      );
    }
    return { checked: counted.length, problems, summary, hover: [], score };
  };

  const checkMotion = (): RuleResult => {
    const problems: RuleProblem[] = [];
    let checked = 0;
    const reduced =
      document.defaultView?.matchMedia("(prefers-reduced-motion: reduce)")
        .matches ?? false;
    if (!reduced) return { checked, problems, summary: "elements", hover: [] };
    // Every element, not only the animated ones, since a page whose
    // stylesheet turns them all off is what the rule asks for.
    checked = new Set(roots.flatMap((root) => all(root)).filter(visible)).size;
    const named = new Set<Element>();
    const isEl = (value: unknown): value is Element =>
      typeof value === "object" &&
      value !== null &&
      Reflect.get(value, "nodeType") === 1;
    for (const animation of document.getAnimations()) {
      const effect = animation.effect;
      const target = effect && "target" in effect ? effect.target : null;
      if (!isEl(target) || !visible(target)) continue;
      if (!roots.some((root) => root === target || root.contains(target)))
        continue;
      if (animation.playState !== "running" || named.has(target)) continue;
      named.add(target);
      const rawName: unknown = Reflect.get(animation, "animationName");
      const name =
        typeof rawName === "string" && rawName !== "" ? rawName : "transition";
      problems.push(
        problem(
          path(target),
          "animates under reduced motion",
          `${path(target)}: ${name} still animates with reduced motion requested`,
        ),
      );
    }
    return { checked, problems, summary: "elements", hover: [] };
  };

  const checkFits = (): RuleResult => {
    const problems: RuleProblem[] = [];
    const hover: RuleHover[] = [];
    let checked = 0;

    const truncated = (truncator: Element): void => {
      const full = (truncator.textContent ?? "").replace(/\s+/g, " ").trim();
      if (
        !fullTextAvailable(truncator, full) &&
        !truncator.hasAttribute("data-plautus-hover")
      ) {
        const id = String(hover.length);
        truncator.setAttribute("data-plautus-hover", id);
        hover.push({
          id,
          full,
          problem: problem(
            path(truncator),
            "no full text",
            `${path(truncator)}: truncated "${full}" (${truncator.scrollWidth}px in ${truncator.clientWidth}px) with no title, aria-label or tooltip holding it, at rest or on hover`,
          ),
        });
      }
      const cut = splitAtCut(truncator);
      if (/\d[:./,-]?$/.test(cut.shown) && /^[:./,-]?\d/.test(cut.hidden))
        problems.push(
          problem(
            path(truncator),
            "cuts a number",
            `${path(truncator)}: cuts a number: shows "${cut.shown}", hides "${cut.hidden}"`,
          ),
        );
    };

    const spill = (text: Box, box: Box, x = true, y = true): number =>
      Math.max(
        x ? box.left - text.left : 0,
        x ? text.right - box.right : 0,
        y ? box.top - text.top - LINE_SLACK : 0,
        y ? text.bottom - box.bottom - LINE_SLACK : 0,
      );

    // Its own box, or for inline text the box that holds it, unless that
    // box scrolls on the axis. Preformatted lines (code) that a
    // scrolling ancestor holds are meant to scroll. Inline text raised
    // or lowered off the baseline (a footnote `sup`) may leave the
    // holder's box on the block axis; a clipping ancestor still counts.
    const overflowsHolder = (el: Element, text: Box): boolean => {
      let holder: Element | null = el;
      let shifted = false;
      while (holder && /^(inline|contents)$/.test(style(holder).display)) {
        if (style(holder).verticalAlign !== "baseline") shifted = true;
        holder = up(holder);
      }
      if (!holder) return false;
      const hs = style(holder);
      const holderParent = up(holder);
      const code =
        hs.whiteSpace.startsWith("pre") &&
        !!holderParent &&
        /auto|scroll/.test(style(holderParent).overflowX);
      const over = spill(
        text,
        paddingBox(holder),
        !code && !/auto|scroll/.test(hs.overflowX),
        !shifted && !/auto|scroll/.test(hs.overflowY),
      );
      if (over <= tolerance) return false;
      problems.push(
        problem(
          path(el),
          "overflows box",
          `${path(el)}: text overflows ${holder === el ? "its box" : path(holder)} by ${px(over)} (text ${px(text.right - text.left)} x ${px(text.bottom - text.top)})`,
        ),
      );
      return true;
    };

    // The nearest ancestor that clips it, on each axis. Text inside a
    // scroll container is reachable, so the walk stops there.
    const cutByAncestor = (el: Element, text: Box): void => {
      let x = true;
      let y = true;
      for (
        let node: Element | null = up(el);
        node && node !== document.documentElement && (x || y);
        node = up(node)
      ) {
        const ns = style(node);
        if (ns.position === "fixed") return;
        const clipX = x && clipped(ns.overflowX);
        const clipY = y && clipped(ns.overflowY);
        const over =
          clipX || clipY ? spill(text, paddingBox(node), clipX, clipY) : 0;
        if (over > tolerance) {
          problems.push(
            problem(
              path(el),
              "cut by ancestor",
              `${path(el)}: text is cut by ${path(node)} by ${px(over)}`,
            ),
          );
          return;
        }
        if (ns.overflowX !== "visible") x = false;
        if (ns.overflowY !== "visible") y = false;
      }
    };

    for (const el of roots.flatMap((root) => all(root))) {
      if (
        el.closest("script, style, template, noscript, option, svg") ||
        !visible(el) ||
        hiddenClass(el) ||
        hiddenOnPurpose(el)
      )
        continue;
      const text = union(ownLines(el));
      if (!text) continue;
      // Text that shows nothing, in a 1px box or placed wholly outside a
      // box that clips it, is hidden on purpose. Its box and its text
      // both count, so text that spills from an empty box still shows.
      const box = el.getBoundingClientRect();
      const extent = union([box, text]) ?? text;
      if (!hasArea(inView(extent, el))) continue;
      checked++;
      const truncator = truncatorOf(el);
      if (truncator) {
        // A box with no width shows no text at all, which is hiding it,
        // so only a cut that shows some text counts.
        const overflowing =
          truncator.scrollWidth - truncator.clientWidth > tolerance &&
          truncator.clientWidth >= 1;
        if (overflowing) truncated(truncator);
        continue;
      }
      if (!overflowsHolder(el, text)) cutByAncestor(el, text);
    }
    return { checked, problems, summary: "text elements", hover };
  };

  const checkBorders = (): RuleResult => {
    const controls = "input, select, textarea, button";
    // The focused element's outline is its focus ring, which may sit
    // inside a structural edge. So is the outline of the option a
    // focused element names in `aria-activedescendant`, and of an
    // `aria-selected` option in a focused composite: focus stays on the
    // composite or its input, and the ring marks the current option.
    const focused = document.activeElement;
    const activeId = focused?.getAttribute("aria-activedescendant");
    const composite =
      "[role=listbox], [role=grid], [role=treegrid], [role=tree], [role=tablist], [role=menu], [role=menubar], [role=radiogroup]";
    const focusRing = (el: Element): boolean => {
      if (el.matches(":focus")) return true;
      if (activeId && el.id === activeId) return true;
      if (el.getAttribute("aria-selected") !== "true" || !focused) return false;
      const parent = up(el);
      return parent !== null && closestUp(parent, composite) === focused;
    };
    // The band an edge paints: `from` pixels outside the border box to
    // `to` pixels outside it, since two edges show as one line only
    // where one band covers the other.
    const grow = (box: DOMRect, by: number): Box => ({
      left: box.left - by,
      right: box.right + by,
      top: box.top - by,
      bottom: box.bottom + by,
    });
    const band = (el: Element, from: number, to: number): Band => {
      const box = el.getBoundingClientRect();
      return { out: grow(box, from), in: grow(box, to) };
    };
    const shadowRing = (el: Element, s: CSSStyleDeclaration): Edge | null => {
      for (const shadow of s.boxShadow.split(/,(?![^(]*\))/)) {
        const color = shadowColor(shadow);
        const [x, y, blur, spread = 0] = [
          ...shadow.replace(color, "").matchAll(/-?[\d.]+px/g),
        ].map((match) => num(match[0]));
        const inset = /\binset\b/.test(shadow);
        if (x === 0 && y === 0 && blur === 0 && spread > 0 && alpha(color))
          return {
            kind: `${px(spread)} ${inset ? "inset " : ""}box-shadow ring`,
            band: inset ? band(el, 0, -spread) : band(el, spread, 0),
          };
      }
      return null;
    };
    // What draws a box around the element: a border on all four sides
    // (form controls are skipped), an outline, or a box-shadow with no
    // offset or blur and a spread. Forced colors repaint a transparent
    // outline, so a resting `outline: 2px solid transparent` counts
    // under them.
    const edge = (el: Element): Edge | null => {
      const s = style(el);
      // A frame around a picture (a flag, a swatch) is part of the
      // picture, not a box of UI around content: images, and anything
      // drawn in its own colors under forced colors, aren't edges here.
      if (
        el.matches("img, svg, picture, canvas, video") ||
        s.forcedColorAdjust === "none"
      )
        return null;
      if (
        !el.matches(controls) &&
        SIDES.every(
          (at) =>
            num(side(s, `border-${at}-width`)) > 0 &&
            !/none|hidden/.test(side(s, `border-${at}-style`)) &&
            alpha(side(s, `border-${at}-color`)) > 0,
        )
      ) {
        // The band takes the thinnest side's width, so an inner edge is
        // painted over only where every side covers it.
        const width = Math.min(
          ...SIDES.map((at) => num(side(s, `border-${at}-width`))),
        );
        return { kind: "bordered box", band: band(el, 0, -width) };
      }
      const outline = num(s.outlineWidth);
      if (
        !focusRing(el) &&
        s.outlineStyle !== "none" &&
        outline > 0 &&
        alpha(s.outlineColor) > 0
      ) {
        const offset = num(s.outlineOffset) || 0;
        return {
          kind: `${s.outlineWidth} outline`,
          band: band(el, offset + outline, offset),
        };
      }
      return s.boxShadow === "none" ? null : shadowRing(el, s);
    };
    // An inner edge whose band lies in the outer edge's band on every
    // side paints over it, so the two show as one line.
    const within = (inner: Band, outer: Band): boolean =>
      inner.out.left >= outer.out.left - tolerance &&
      inner.in.left <= outer.in.left + tolerance &&
      inner.out.top >= outer.out.top - tolerance &&
      inner.in.top <= outer.in.top + tolerance &&
      inner.out.right <= outer.out.right + tolerance &&
      inner.in.right >= outer.in.right - tolerance &&
      inner.out.bottom <= outer.out.bottom + tolerance &&
      inner.in.bottom >= outer.in.bottom - tolerance;
    // A menu below its field, or an open tooltip beside its trigger,
    // sits in the box's markup and paints outside it, so it draws no
    // second box. Content that a scroll area between them hides is
    // inside once scrolled to.
    const outside = (
      el: Element,
      inner: Box,
      outerEl: Element,
      outer: Box,
    ): boolean => {
      for (
        let node: Element | null = up(el);
        node && node !== outerEl;
        node = up(node)
      ) {
        const ns = style(node);
        if (ns.overflowX !== "visible" || ns.overflowY !== "visible")
          return false;
      }
      return (
        Math.min(inner.right, outer.right) - Math.max(inner.left, outer.left) <=
          tolerance ||
        Math.min(inner.bottom, outer.bottom) - Math.max(inner.top, outer.top) <=
          tolerance
      );
    };
    // The color behind the element: its own background, or that of a
    // `::before` or `::after` that fills its box (a selected segment's
    // layer), or else its nearest ancestor's.
    const fill = (el: Element): string | null => {
      const color = style(el).backgroundColor;
      if (alpha(color) > 0) return color;
      const box = el.getBoundingClientRect();
      for (const pseudo of ["::before", "::after"]) {
        const s = style(el, pseudo);
        if (
          s.content !== "none" &&
          /absolute|fixed/.test(s.position) &&
          alpha(s.backgroundColor) > 0 &&
          num(s.width) >= box.width - 4 &&
          num(s.height) >= box.height - 4
        )
          return s.backgroundColor;
      }
      return null;
    };
    const background = (el: Element): string => {
      for (let node: Element | null = el; node; node = up(node)) {
        const color = fill(node);
        if (color) return color;
      }
      return "transparent";
    };
    const inScope = (el: Element): boolean =>
      roots.some((root) => containsUp(root, el));
    const problems: RuleProblem[] = [];
    let checked = 0;
    for (const el of roots.flatMap((root) => all(root))) {
      if (!visible(el) || hiddenClass(el) || hiddenOnPurpose(el)) continue;
      const own = edge(el);
      if (!own) continue;
      checked++;
      let outer: Element | null = up(el);
      while (outer && inScope(outer) && !edge(outer)) outer = up(outer);
      if (!outer || !inScope(outer)) continue;
      const around = edge(outer);
      if (
        !around ||
        within(own.band, around.band) ||
        outside(el, own.band.out, outer, around.band.in)
      )
        continue;
      const inner = background(el);
      if (inner === background(outer))
        problems.push(
          problem(
            path(el),
            "nested edge",
            `${path(el)}: ${own.kind} inside ${around.kind} ${path(outer)}, both on ${inner}`,
          ),
        );
    }
    return { checked, problems, summary: "boxes with an edge", hover: [] };
  };

  const checkOverflow = (): RuleResult => {
    const doc = document.documentElement;
    const wide = doc.scrollWidth - doc.clientWidth;
    const tall = doc.scrollHeight - doc.clientHeight;
    const rtlPage = rtl(doc);
    const sticksOut = (el: Element): boolean => {
      const box = el.getBoundingClientRect();
      return rtlPage
        ? box.left < -tolerance
        : box.right > doc.clientWidth + tolerance;
    };
    const inClip = (el: Element): boolean => {
      for (let node: Element | null = up(el); node; node = up(node)) {
        if (node === doc || node === document.body) return false;
        if (!style(node).overflowX.includes("visible")) return true;
      }
      return false;
    };
    // A box with no width or no height adds nothing to the scroll
    // width, such as a closed calendar at `max-height: 0`, so it's
    // never named. A wrapper with `display: contents` has no box at all.
    const boxed = (el: Element): boolean => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    const boxedParent = (el: Element): Element | null => {
      let node: Element | null = up(el);
      while (node && node !== document.body && !boxed(node)) node = up(node);
      return node;
    };
    const problems: RuleProblem[] = [];
    if (wide > tolerance) {
      // Name where the overflow starts: elements past the edge whose
      // nearest parent with a box is not, so a wide box is named once,
      // not with every child it carries past the edge.
      const culprits = all(document.body)
        .filter((el) => el.ownerDocument === document)
        .filter((el) => {
          if (!sticksOut(el) || !boxed(el) || inClip(el)) return false;
          const parent = boxedParent(el);
          return !(parent && sticksOut(parent));
        });
      problems.push(
        problem(
          "page",
          "scrolls sideways",
          `page scrolls sideways: scrollWidth ${doc.scrollWidth}px, clientWidth ${doc.clientWidth}px`,
        ),
        ...culprits.slice(0, 5).map((el) => {
          const box = el.getBoundingClientRect();
          return problem(
            path(el),
            "widens page",
            `${path(el)}: spans ${px(box.left)} to ${px(box.right)}`,
          );
        }),
      );
    }
    if (request.vertical && tall > tolerance)
      problems.push(
        problem(
          "page",
          "scrolls down",
          `page scrolls down: scrollHeight ${doc.scrollHeight}px, clientHeight ${doc.clientHeight}px`,
        ),
      );
    return {
      checked: all(document.body).filter((el) => el.ownerDocument === document)
        .length,
      problems,
      summary: "elements on the page",
      hover: [],
    };
  };

  const checkRing = (): RuleResult => {
    const probe = document.createElement("div");
    probe.style.color = "Highlight";
    document.body.append(probe);
    const highlight = style(probe).color;
    probe.remove();
    // A field keeps a 2px resting box, since forced colors repaint its
    // transparent outline; its focus ring is wider. Other resting
    // edges, a card's border or a button's box, are 1px.
    const fields =
      "input, textarea, select, [contenteditable=true], [role=combobox], [role=textbox], [role=searchbox], [role=spinbutton]";
    // An element and its pseudo-elements draw one ring together, so a
    // ring drawn twice over one box is never counted twice.
    const ringParts = (el: Element): string[] => {
      const resting = el.matches(fields) && !el.matches(":focus") ? 2 : 1;
      const parts: string[] = [];
      for (const pseudo of [undefined, "::before", "::after"]) {
        const s = style(el, pseudo);
        if (pseudo && s.content === "none") continue;
        const on = pseudo ? `${pseudo} ` : "";
        const width = num(s.outlineWidth);
        if (
          s.outlineStyle !== "none" &&
          alpha(s.outlineColor) > 0 &&
          (width > resting || (width > 0 && s.outlineColor === highlight))
        )
          parts.push(`${on}outline ${s.outlineWidth} ${s.outlineColor}`);
        else if (
          SIDES.some(
            (at) =>
              num(side(s, `border-${at}-width`)) > 0 &&
              !/none|hidden/.test(side(s, `border-${at}-style`)) &&
              side(s, `border-${at}-color`) === highlight,
          )
        )
          parts.push(`${on}border ${highlight}`);
      }
      return parts;
    };
    const skip = request.skip ?? "";
    const problems: RuleProblem[] = [];
    let checked = 0;
    // Each element in scope is one group, such as one pane of a split
    // view, with at most one ring of its own.
    for (const root of roots) {
      const rings: RuleProblem[] = [];
      for (const el of all(root)) {
        const owner = skip ? closestUp(el, skip) : null;
        if ((owner && owner !== root && containsUp(root, owner)) || !shown(el))
          continue;
        checked++;
        const parts = ringParts(el);
        if (parts.length)
          rings.push(
            problem(path(el), "ring", `${path(el)}: ${parts.join(", ")}`),
          );
      }
      if (rings.length > 1)
        problems.push(
          problem(
            root === document.documentElement ? "page" : path(root),
            "rings",
            `${rings.length} rings${roots.length > 1 ? ` in ${path(root)}` : ""}, at most 1 allowed`,
          ),
          ...rings,
        );
    }
    return { checked, problems, summary: "elements", hover: [] };
  };

  // What a pointer or the keyboard reaches: links, buttons, form fields,
  // button roles and anything with a tabindex. An element the scope
  // names counts too when it is one, or holds none, since then it is
  // the control a test points at; a container only holds its controls.
  const CONTROLS =
    "a[href], area[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]";
  const skipped = (el: Element): boolean =>
    !!closestUp(el, "script, style, template, noscript, head") ||
    !visible(el) ||
    hiddenClass(el) ||
    hiddenOnPurpose(el);
  const usable = (el: Element): boolean =>
    !el.matches(":disabled") && !closestUp(el, "[inert]") && shown(el);
  const inOrder = (els: Iterable<Element>): Element[] =>
    [...new Set(els)].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
  const isPage = (el: Element): boolean =>
    el === el.ownerDocument.documentElement || el === el.ownerDocument.body;
  const controlEls = (): Element[] =>
    inOrder(
      roots.flatMap((root) => {
        const found = inside(root).filter((node) => node.matches(CONTROLS));
        const own =
          !isPage(root) && (root.matches(CONTROLS) || found.length === 0);
        return own ? [root, ...found] : found;
      }),
    );
  const controls = (): Element[] => controlEls().filter(usable);
  // Every control, shown or not, because `touch` must see the ones
  // a hover hides; disabled and inert ones can never be operated.
  const touchControls = (): Element[] =>
    controlEls().filter(
      (el) => !el.matches(":disabled") && !closestUp(el, "[inert]"),
    );
  const sizeOf = (box: Box): string =>
    `${px(box.right - box.left)} x ${px(box.bottom - box.top)}`;
  const boxOf = (el: Element): Box => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { left, right, top, bottom };
  };
  const gapBetween = (a: Box, b: Box): number =>
    Math.hypot(
      Math.max(0, b.left - a.right, a.left - b.right),
      Math.max(0, b.top - a.bottom, a.top - b.bottom),
    );
  const finishTransitions = (): void => {
    for (const animation of document.getAnimations())
      if (animation instanceof CSSTransition) animation.finish();
  };

  // The points a pointer may land on: the center, and halfway from it
  // to each edge, so a rounded corner is never taken for a cover. Only
  // points in the window are tested, since nothing hits outside it.
  // The innermost element at a point in `el`'s document, through
  // shadow roots and same-origin frames, so a host never reads as
  // covering its own shadow content and a frame's content hits
  // above its element. Coordinates translate by each frame's box.
  const hitAt = (el: Element, x: number, y: number): Element | null => {
    let px = x;
    let py = y;
    for (let doc: Document = el.ownerDocument; doc !== document;) {
      const frame = frameElementOf(doc);
      if (!frame) break;
      const rect = frame.getBoundingClientRect();
      px += rect.left;
      py += rect.top;
      doc = frame.ownerDocument;
    }
    let hit: Element | null = document.elementFromPoint(px, py);
    for (let depth = 0; hit && depth < 16; depth++) {
      if (hit.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(px, py);
        if (inner && inner !== hit) {
          hit = inner;
          continue;
        }
      }
      const frameDoc = frameDocumentOf(hit);
      if (frameDoc) {
        const rect = hit.getBoundingClientRect();
        const inner = frameDoc.elementFromPoint(px - rect.left, py - rect.top);
        if (inner && inner !== hit) {
          px -= rect.left;
          py -= rect.top;
          hit = inner;
          continue;
        }
      }
      break;
    }
    return hit;
  };

  const covers = (
    el: Element,
  ): { names: string[]; tested: number; cover: Element | null } => {
    const box = el.getBoundingClientRect();
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    const dx = box.width / 4;
    const dy = box.height / 4;
    const points = [
      { name: "center", x, y },
      { name: "top", x, y: y - dy },
      { name: "right", x: x + dx, y },
      { name: "bottom", x, y: y + dy },
      { name: "left", x: x - dx, y },
    ];
    const doc = el.ownerDocument.documentElement;
    const names: string[] = [];
    let tested = 0;
    let cover: Element | null = null;
    for (const point of points) {
      if (
        point.x < 0 ||
        point.y < 0 ||
        point.x >= doc.clientWidth ||
        point.y >= doc.clientHeight
      )
        continue;
      tested++;
      const hit = hitAt(el, point.x, point.y);
      // A label that activates the control reaches it too.
      if (hit && (containsUp(el, hit) || hit.closest("label")?.control === el))
        continue;
      names.push(point.name);
      cover ??= hit;
    }
    return { names, tested, cover };
  };

  // What covers a focused element as the eye sees it. Hit testing
  // passes through an element with `pointer-events: none`, as a slider
  // handle dragged through its track has, so the element takes the
  // pointer while it is tested.
  const coversSeen = (
    el: Element,
  ): { names: string[]; tested: number; cover: Element | null } => {
    if (!(el instanceof HTMLElement || el instanceof SVGElement))
      return covers(el);
    if (style(el).pointerEvents !== "none") return covers(el);
    const had = el.getAttribute("style");
    el.style.setProperty("pointer-events", "auto", "important");
    try {
      return covers(el);
    } finally {
      if (had === null) el.removeAttribute("style");
      else el.setAttribute("style", had);
    }
  };

  // Brings a control into the middle of the window when it isn't wholly
  // in it, keeping where every scroller was, so `restoreScroll` puts
  // the page back as it was found.
  const scrolls = new Map<Element, readonly [number, number]>();
  const windowAt = [scrollX, scrollY] as const;
  const bringIntoView = (el: Element): void => {
    const box = el.getBoundingClientRect();
    const doc = document.documentElement;
    if (
      box.left >= 0 &&
      box.top >= 0 &&
      box.right <= doc.clientWidth &&
      box.bottom <= doc.clientHeight
    )
      return;
    for (let node: Element | null = up(el); node; node = up(node))
      if (!scrolls.has(node))
        scrolls.set(node, [node.scrollLeft, node.scrollTop]);
    el.scrollIntoView({
      block: "center",
      inline: "center",
      behavior: "instant",
    });
  };
  const restoreScroll = (): void => {
    for (const [node, [left, top]] of scrolls)
      node.scrollTo({ left, top, behavior: "instant" });
    window.scrollTo({
      left: windowAt[0],
      top: windowAt[1],
      behavior: "instant",
    });
  };

  const checkOccluded = (): RuleResult => {
    const problems: RuleProblem[] = [];
    let checked = 0;
    try {
      for (const el of controls()) {
        // A control that lets the pointer through opts out of it.
        if (style(el).pointerEvents === "none") continue;
        bringIntoView(el);
        const { names, tested, cover } = covers(el);
        if (tested === 0) continue;
        checked++;
        if (names.length === 0) continue;
        const box = boxOf(el);
        const above = cover ? boxOf(cover) : box;
        const overlap = {
          left: Math.max(box.left, above.left),
          right: Math.min(box.right, above.right),
          top: Math.max(box.top, above.top),
          bottom: Math.min(box.bottom, above.bottom),
        };
        problems.push(
          problem(
            path(el),
            "covered",
            `${path(el)}: covered by ${cover ? path(cover) : "nothing the pointer reaches"} at ${names.join(", ")}, ${names.length} of ${tested} points (it overlaps ${sizeOf(overlap)} of ${sizeOf(box)})`,
          ),
        );
      }
    } finally {
      restoreScroll();
    }
    return { checked, problems, summary: "controls", hover: [] };
  };

  // An inline link in a sentence: its line holds other text, so WCAG
  // 2.5.8 exempts it from the target size.
  const inSentence = (el: Element): boolean => {
    if (style(el).display !== "inline") return false;
    let block: Element | null = up(el);
    while (block && /^(inline|contents)$/.test(style(block).display))
      block = up(block);
    const words = (node: Node | null): string =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    return words(block).length > words(el).length;
  };

  const checkTarget = (): RuleResult => {
    const min = request.min ?? 24;
    const radius = min / 2;
    const otherDocs = [...new Set(roots.map((root) => root.ownerDocument))];
    const others = otherDocs
      .flatMap((doc) => (doc.body ? all(doc.body) : []))
      .filter((node) => node.matches(CONTROLS) && usable(node));
    const small = (box: Box): boolean =>
      box.right - box.left < min - tolerance ||
      box.bottom - box.top < min - tolerance;
    const center = (box: Box): { x: number; y: number } => ({
      x: (box.left + box.right) / 2,
      y: (box.top + box.bottom) / 2,
    });
    const problems: RuleProblem[] = [];
    let checked = 0;
    for (const el of controls()) {
      if (inSentence(el)) continue;
      checked++;
      const box = boxOf(el);
      if (!small(box)) continue;
      const at = center(box);
      // WCAG 2.5.8's spacing: a small target passes only when a circle of
      // the minimum's diameter on its center meets no other target, nor
      // the circle of another undersized one.
      let met: { el: Element; gap: number } | null = null;
      for (const other of others) {
        if (other === el || containsUp(other, el) || containsUp(el, other))
          continue;
        const near = boxOf(other);
        const to = center(near);
        const gap = Math.hypot(
          Math.max(near.left - at.x, 0, at.x - near.right),
          Math.max(near.top - at.y, 0, at.y - near.bottom),
        );
        const hit =
          gap < radius - tolerance ||
          (small(near) &&
            Math.hypot(to.x - at.x, to.y - at.y) < min - tolerance);
        if (hit && (!met || gap < met.gap)) met = { el: other, gap };
      }
      if (!met) continue;
      problems.push(
        problem(
          path(el),
          "small target",
          `${path(el)}: ${sizeOf(box)}, under ${min}px, and its ${min}px circle meets ${path(met.el)}, ${px(met.gap)} from its center`,
        ),
      );
    }
    return { checked, problems, summary: "targets", hover: [] };
  };

  // The lines a block lays out itself, grouped from its text's rects
  // and its inline children's, since a child block lays out its own.
  const blockLines = (el: Element): Box[] => {
    const rects: DOMRect[] = [];
    for (const node of textsOf(el)) {
      if (!node.textContent?.trim()) continue;
      let holder: Element | null = node.parentElement;
      while (
        holder &&
        holder !== el &&
        /^(inline|contents)$/.test(style(holder).display)
      )
        holder = up(holder);
      if (holder !== el) continue;
      for (const rect of trimmedRects(node))
        if (rect.width && rect.height) rects.push(rect);
    }
    rects.sort((a, b) => a.top - b.top);
    const lines: Box[] = [];
    for (const rect of rects) {
      const line = lines.at(-1);
      if (line && rect.top < line.bottom - rect.height / 2) {
        line.left = Math.min(line.left, rect.left);
        line.right = Math.max(line.right, rect.right);
        line.bottom = Math.max(line.bottom, rect.bottom);
      } else
        lines.push({
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        });
    }
    return lines;
  };

  const checkReadable = (): RuleResult => {
    const minPx = request.minPx ?? 12;
    const maxChars = request.maxLineChars ?? 80;
    // An average character, from a sentence of lowercase letters,
    // capitals, spaces and digits, since no one glyph's width stands
    // for a line of text.
    const SAMPLE = "The quick brown fox jumps over the lazy dog, 1234. ";
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("plautus: no 2d context to measure a font");
    const charWidth = (s: CSSStyleDeclaration): number => {
      ctx.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      return ctx.measureText(SAMPLE).width / SAMPLE.length;
    };
    const problems: RuleProblem[] = [];
    let checked = 0;
    for (const el of roots.flatMap((root) => all(root))) {
      if (el.closest("svg") || skipped(el)) continue;
      const own = union(ownLines(el));
      if (own && hasArea(inView(own, el))) {
        checked++;
        const size = num(style(el).fontSize);
        if (size < minPx - tolerance)
          problems.push(
            problem(
              path(el),
              "small text",
              `${path(el)}: text ${px(size)}, under ${minPx}px`,
            ),
          );
      }
      if (maxChars <= 0 || /^(inline|contents)$/.test(style(el).display))
        continue;
      const lines = blockLines(el);
      if (lines.length === 0) continue;
      // Prose: a paragraph or a list item, or a run of three lines.
      if (!el.matches("p, li, dd") && lines.length < 3) continue;
      const widest = Math.max(...lines.map((line) => line.right - line.left));
      const chars = widest / charWidth(style(el));
      if (chars > maxChars + 0.5)
        problems.push(
          problem(
            path(el),
            "long lines",
            `${path(el)}: lines up to ${px(widest)} wide, about ${Math.round(chars)} characters, over ${maxChars}`,
          ),
        );
    }
    return { checked, problems, summary: "text elements", hover: [] };
  };

  const checkScroll = (): RuleResult => {
    const maxPx = request.maxPx ?? 4;
    const doc = document.documentElement;
    const problems: RuleProblem[] = [];
    let checked = 0;
    for (const el of roots.flatMap((root) => all(root))) {
      if (skipped(el)) continue;
      // The body's overflow moves to the window when the root's is
      // visible, so the root stands for both.
      if (el === document.body && style(doc).overflow === "visible") continue;
      checked++;
      const s = style(el);
      const page = el === doc;
      const axes = [
        {
          way: "down",
          kind: "stray scroll y",
          overflow: s.overflowY,
          size: "Height",
          scroll: el.scrollHeight,
          client: el.clientHeight,
        },
        {
          way: "sideways",
          kind: "stray scroll x",
          overflow: s.overflowX,
          size: "Width",
          scroll: el.scrollWidth,
          client: el.clientWidth,
        },
      ];
      for (const axis of axes) {
        // The root scrolls the window unless it hides its overflow.
        const scrolls = page
          ? !/hidden|clip/.test(axis.overflow)
          : /auto|scroll/.test(axis.overflow);
        const extra = axis.scroll - axis.client;
        if (!scrolls || extra < 0.5 || extra > maxPx) continue;
        const at = page ? "page" : path(el);
        problems.push(
          problem(
            at,
            axis.kind,
            `${at}: scrolls ${px(extra)} ${axis.way} (scroll${axis.size} ${px(axis.scroll)}, client${axis.size} ${px(axis.client)}), a scrollbar from rounding`,
          ),
        );
      }
    }
    return { checked, problems, summary: "elements", hover: [] };
  };

  const checkImages = async (): Promise<RuleResult> => {
    const dpr = devicePixelRatio;
    const problems: RuleProblem[] = [];
    let checked = 0;
    const round = (n: number): number => Math.round(n * 100) / 100;
    for (const node of roots.flatMap((root) => all(root))) {
      if (node.tagName !== "IMG" || skipped(node)) continue;
      // eslint-disable-next-line typescript/consistent-type-assertions -- an IMG element in its own realm (a frame)
      const img = node as HTMLImageElement;
      // Only a decoded bitmap: a vector source is sharp at any size.
      if (!img.complete || img.naturalWidth === 0) continue;
      if (/\.svg(?:[?#]|$)|^data:image\/svg/i.test(img.currentSrc)) continue;
      // The natural size is per CSS px when a srcset density applies,
      // so the pixels come from the source alone.
      let pixels = { width: img.naturalWidth, height: img.naturalHeight };
      if (img.srcset || img.closest("picture")) {
        const probe = new Image();
        probe.src = img.currentSrc;
        await probe.decode().catch(() => undefined);
        if (probe.naturalWidth > 0)
          pixels = { width: probe.naturalWidth, height: probe.naturalHeight };
      }
      const s = style(img);
      const box = img.getBoundingClientRect();
      const cw =
        box.width -
        num(s.borderLeftWidth) -
        num(s.borderRightWidth) -
        num(s.paddingLeft) -
        num(s.paddingRight);
      const ch =
        box.height -
        num(s.borderTopWidth) -
        num(s.borderBottomWidth) -
        num(s.paddingTop) -
        num(s.paddingBottom);
      if (cw <= 0 || ch <= 0) continue;
      checked++;
      const iw = img.naturalWidth;
      const ih = img.naturalHeight;
      const fit = s.objectFit;
      const contain = Math.min(cw / iw, ch / ih);
      const scale =
        fit === "contain"
          ? contain
          : fit === "cover"
            ? Math.max(cw / iw, ch / ih)
            : fit === "none"
              ? 1
              : fit === "scale-down"
                ? Math.min(contain, 1)
                : null;
      const drawn =
        scale === null
          ? { width: cw, height: ch }
          : { width: iw * scale, height: ih * scale };
      const at = path(img);
      const from = `${pixels.width} x ${pixels.height} pixels`;
      const size = `${px(drawn.width)} x ${px(drawn.height)}`;
      const need = Math.max(
        (drawn.width * dpr) / pixels.width,
        (drawn.height * dpr) / pixels.height,
      );
      if (
        drawn.width > pixels.width / dpr + tolerance ||
        drawn.height > pixels.height / dpr + tolerance
      )
        problems.push(
          problem(
            at,
            "upscaled",
            `${at}: drawn ${size} from ${from} at ${dpr}x, upscaled ${round(need)}x`,
          ),
        );
      const aspect = cw / ch;
      const natural = iw / ih;
      if (scale === null && Math.abs(aspect / natural - 1) > 0.01)
        problems.push(
          problem(
            at,
            "stretched",
            `${at}: drawn ${size}, aspect ${round(aspect)} where its own is ${round(natural)}, stretched by object-fit fill`,
          ),
        );
      if (
        pixels.width > 2 * drawn.width * dpr &&
        pixels.height > 2 * drawn.height * dpr
      )
        problems.push(
          problem(
            at,
            "oversized",
            `${at}: ${from} drawn at ${size}, ${round(1 / need)}x what ${dpr}x needs`,
          ),
        );
    }
    return { checked, problems, summary: "images", hover: [] };
  };

  const checkProximity = (): RuleResult => {
    // The multiple a consumer holds groups to, so a guideline other
    // than the shipped twice needs no fork; a non-positive value
    // falls back to that default instead of passing everything.
    const ratio =
      request.ratio !== undefined && request.ratio > 0 ? request.ratio : 2;
    // What a reader sees of an item: its text and icons, its pictures,
    // or else its box.
    const drawnOf = (el: Element): Box => {
      const pictures = all(el)
        .filter((node) => node.matches("img, video, canvas"))
        .filter((pic) => visible(pic))
        .map(boxOf);
      const own = ink(el);
      return union([...(own ? [own] : []), ...pictures]) ?? boxOf(el);
    };
    interface Gap {
      readonly gap: number;
      readonly from: Element;
      readonly to: Element;
    }
    const groups = roots.map((group) => {
      const items = (
        request.items
          ? inside(group).filter((node) => node.matches(request.items ?? ""))
          : composedChildren(group)
      )
        .filter((item) => !skipped(item))
        .map((item) => ({ el: item, ink: drawnOf(item) }));
      // The widest gap inside, by each item's nearest neighbor only, so
      // the far ends of a long list don't count as a gap.
      let widest: Gap | null = null;
      for (const item of items) {
        let nearest: Gap | null = null;
        for (const other of items) {
          if (other === item) continue;
          const gap = gapBetween(item.ink, other.ink);
          if (!nearest || gap < nearest.gap)
            nearest = { gap, from: item.el, to: other.el };
        }
        if (nearest && (!widest || nearest.gap > widest.gap)) widest = nearest;
      }
      return { el: group, ink: union(items.map((item) => item.ink)), widest };
    });
    const problems: RuleProblem[] = [];
    const seen = new Set<string>();
    let checked = 0;
    for (const [index, group] of groups.entries()) {
      if (!group.ink) continue;
      checked++;
      let nearest: { gap: number; index: number } | null = null;
      for (const [at, other] of groups.entries()) {
        if (at === index || !other.ink) continue;
        const gap = gapBetween(group.ink, other.ink);
        if (!nearest || gap < nearest.gap) nearest = { gap, index: at };
      }
      const other = nearest ? groups[nearest.index] : undefined;
      if (!nearest || !other) continue;
      const pair = [index, nearest.index].sort().join(" ");
      const inner =
        group.widest && (!other.widest || group.widest.gap >= other.widest.gap)
          ? group.widest
          : other.widest;
      if (
        seen.has(pair) ||
        !inner ||
        nearest.gap >= ratio * inner.gap - tolerance
      )
        continue;
      seen.add(pair);
      problems.push(
        problem(
          path(group.el),
          "groups too close",
          `${path(group.el)}: ${px(nearest.gap)} from ${path(other.el)}, under ${ratio === 2 ? "twice" : `${ratio} times`} ${px(inner.gap)}, the widest gap inside a group (${path(inner.from)} to ${path(inner.to)})`,
        ),
      );
    }
    return { checked, problems, summary: "groups", hover: [] };
  };

  // Hex for an opaque rgb color, since a stylesheet holds it so and the
  // reader searches for it.
  const hex = (color: string): string => {
    const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (!match) return color;
    return `#${match
      .slice(1)
      .map((part) => Number(part).toString(16).padStart(2, "0"))
      .join("")}`;
  };
  const channels = (color: string): number[] | null => {
    const match = /rgba?\(([^)]+)\)/.exec(color);
    if (!match) return null;
    const parts = (match[1] ?? "")
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map((part) => num(part));
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
  };

  // Every custom property on the root, as the cascade computes it: those
  // the computed style lists, and those a `:root` or `html` rule
  // declares, since not every browser lists them.
  const declared = (list: CSSStyleDeclaration): string[] =>
    Array.from({ length: list.length }, (_, i) => list.item(i)).filter((name) =>
      name.startsWith("--"),
    );
  const rootProperties = (rootStyle: CSSStyleDeclaration): Set<string> => {
    const names = new Set(declared(rootStyle));
    for (const sheet of document.styleSheets) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of rules)
        if (
          rule instanceof CSSStyleRule &&
          /^(:root|html)$/.test(rule.selectorText.trim())
        )
          for (const name of declared(rule.style)) names.add(name);
    }
    return names;
  };

  interface TokenSets {
    readonly colors: Set<string>;
    readonly sizes: Set<number>;
    readonly heights: Set<number>;
    readonly ratios: Set<number>;
    readonly weights: Set<number>;
  }

  // The tokens as computed values: each color through a probe's color,
  // each length through its font size, so `#fff` and `1rem` compare.
  const tokenSets = (tokens: RuleTokens, probe: HTMLElement): TokenSets => {
    const colorOf = (value: string): string | null => {
      probe.style.color = "";
      probe.style.color = value;
      return probe.style.color === "" ? null : style(probe).color;
    };
    const lengthOf = (value: string): number | null => {
      if (value.endsWith("%")) return null;
      probe.style.fontSize = "";
      probe.style.fontSize = value;
      return probe.style.fontSize === "" ? null : num(style(probe).fontSize);
    };
    const sets: TokenSets = {
      colors: new Set(),
      sizes: new Set(),
      heights: new Set(),
      ratios: new Set(),
      weights: new Set(),
    };
    const add = <T>(set: Set<T>, value: T | null): void => {
      if (value !== null) set.add(value);
    };
    for (const value of tokens.colors ?? []) add(sets.colors, colorOf(value));
    for (const value of tokens.fontSizes ?? [])
      add(sets.sizes, lengthOf(value));
    for (const value of tokens.lineHeights ?? [])
      if (/^[\d.]+$/.test(value)) sets.ratios.add(num(value));
      else add(sets.heights, lengthOf(value));
    for (const value of tokens.fontWeights ?? []) sets.weights.add(num(value));
    if (!tokens.fromRoot) return sets;
    // A root token is a color, a length (a size or a line height), or a
    // number (a weight, or a line height ratio), since a custom property
    // carries no type.
    const rootStyle = style(document.documentElement);
    for (const name of rootProperties(rootStyle)) {
      const value = rootStyle.getPropertyValue(name).trim();
      if (!value) continue;
      const n = /^-?\d*\.?\d+$/.test(value) ? num(value) : null;
      const color = n === null ? colorOf(value) : null;
      const length = n === null && !color ? lengthOf(value) : null;
      if (n !== null && Number.isInteger(n) && n >= 1 && n <= 1000)
        sets.weights.add(n);
      add(sets.ratios, n);
      add(sets.colors, color);
      add(sets.sizes, length);
      add(sets.heights, length);
    }
    return sets;
  };

  const checkTokens = (): RuleResult => {
    const tokens = request.tokens;
    if (!tokens) throw new Error("plautus: the tokens rule needs tokens");
    const probe = document.createElement("div");
    probe.style.cssText = "position: absolute; visibility: hidden";
    document.body.append(probe);
    let sets: TokenSets;
    try {
      sets = tokenSets(tokens, probe);
    } finally {
      probe.remove();
    }
    const { colors, sizes, heights, ratios, weights } = sets;
    const checks = {
      colors: tokens.colors !== null || colors.size > 0,
      sizes: tokens.fontSizes !== null || sizes.size > 0,
      heights:
        tokens.lineHeights !== null || heights.size > 0 || ratios.size > 0,
      weights: tokens.fontWeights !== null || weights.size > 0,
    };
    // With no kind to hold, every page would pass.
    if (!Object.values(checks).some(Boolean))
      throw new Error(
        "plautus: no tokens to hold to: pass colors, fontSizes, lineHeights or fontWeights, or fromRoot with custom properties on :root",
      );
    const near = (set: Set<number>, value: number, by = tolerance) =>
      [...set].some((token) => Math.abs(token - value) <= by);
    const nearestLength = (set: Set<number>, value: number): string => {
      const best = [...set].sort(
        (a, b) => Math.abs(a - value) - Math.abs(b - value),
      )[0];
      return best === undefined ? "" : `; nearest ${px(best)}`;
    };
    const nearestColor = (value: string): string => {
      const from = channels(value);
      let best: { color: string; d: number } | null = null;
      for (const token of colors) {
        const to = channels(token);
        if (!from || !to) continue;
        const d = Math.hypot(
          (from[0] ?? 0) - (to[0] ?? 0),
          (from[1] ?? 0) - (to[1] ?? 0),
          (from[2] ?? 0) - (to[2] ?? 0),
        );
        if (!best || d < best.d) best = { color: token, d };
      }
      return best ? `; nearest ${hex(best.color)}` : "";
    };
    // Each value off the tokens once, at the first element that uses
    // it, with how many use it, so one stray color isn't a
    // hundred findings.
    interface Off {
      readonly el: Element;
      readonly prop: string;
      readonly value: string;
      readonly hint: string;
      n: number;
    }
    const off = new Map<string, Off>();
    const note = (
      el: Element,
      prop: string,
      value: string,
      hint: string,
    ): void => {
      const found = off.get(`${prop} ${value}`);
      if (found) found.n++;
      else off.set(`${prop} ${value}`, { el, prop, value, hint, n: 1 });
    };
    // The colors an element paints: its text's, only if it has text, its
    // background, and each border side's that draws. Transparent paints
    // nothing, and a border in the text's color is `currentColor`.
    const painted = (
      s: CSSStyleDeclaration,
      text: boolean,
    ): { prop: string; value: string }[] =>
      [
        ...(text ? [{ prop: "color", value: s.color }] : []),
        { prop: "background-color", value: s.backgroundColor },
        ...SIDES.filter(
          (at) =>
            num(side(s, `border-${at}-width`)) > 0 &&
            !/none|hidden/.test(side(s, `border-${at}-style`)),
        ).map((at) => ({
          prop: "border-color",
          value: side(s, `border-${at}-color`),
        })),
      ].filter(
        ({ prop, value }) =>
          alpha(value) > 0 && !(prop === "border-color" && value === s.color),
      );
    const forced = matchMedia("(forced-colors: active)").matches;
    let checked = 0;
    for (const el of roots.flatMap((root) => all(root))) {
      if (el.closest("svg") || skipped(el)) continue;
      checked++;
      const s = style(el);
      const text = hasOwnText(el);
      // System colors paint under forced colors, unless an element keeps
      // its own.
      if (checks.colors && (!forced || s.forcedColorAdjust === "none"))
        for (const { prop, value } of painted(s, text))
          if (!colors.has(value))
            note(el, prop, hex(value), nearestColor(value));
      if (!text) continue;
      const size = num(s.fontSize);
      if (checks.sizes && !near(sizes, size))
        note(el, "font-size", px(size), nearestLength(sizes, size));
      const height = num(s.lineHeight);
      if (
        checks.heights &&
        s.lineHeight !== "normal" &&
        !near(heights, height) &&
        !near(ratios, height / size, 0.01)
      )
        note(el, "line-height", px(height), nearestLength(heights, height));
      const weight = num(s.fontWeight);
      if (checks.weights && !weights.has(weight))
        note(el, "font-weight", String(weight), "");
    }
    const problems = [...off.values()].map(({ el, prop, value, hint, n }) =>
      problem(
        path(el),
        `off-token ${prop}`,
        `${path(el)}: ${prop} ${value} is not a token, on ${n} ${n === 1 ? "element" : "elements"}${hint}`,
      ),
    );
    return { checked, problems, summary: "elements", hover: [] };
  };

  const checkSpacing = (): RuleResult => {
    const scale = request.scale ?? [
      0, 2, 4, 8, 12, 16, 24, 32, 40, 48, 64, 80, 96,
    ];
    const PROPS = [
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "margin-top",
      "margin-right",
      "margin-bottom",
      "margin-left",
      "row-gap",
      "column-gap",
    ];
    // On the scale, or a pixel off it, since a 1px border is often
    // taken back from the padding beside it.
    const onScale = (value: number): boolean =>
      scale.some((at) =>
        [at - 1, at, at + 1].some(
          (to) => Math.abs(Math.abs(value) - to) <= tolerance,
        ),
      );
    const nearest = (value: number): number =>
      [...scale].sort(
        (a, b) => Math.abs(a - Math.abs(value)) - Math.abs(b - Math.abs(value)),
      )[0] ?? 0;
    const problems: RuleProblem[] = [];
    let checked = 0;
    for (const el of roots.flatMap((root) => all(root))) {
      if (el.closest("svg") || skipped(el)) continue;
      checked++;
      // Computed values, not used ones: an `auto` margin or a `normal`
      // gap is a keyword, and a percentage is relative, so neither is
      // a step to hold.
      const map =
        typeof el.computedStyleMap === "function"
          ? el.computedStyleMap()
          : null;
      const s = style(el);
      const read = (prop: string): number | null => {
        if (map) {
          const value = map.get(prop);
          return value instanceof CSSUnitValue && value.unit === "px"
            ? value.value
            : null;
        }
        const raw = s.getPropertyValue(prop);
        return /^-?[\d.]+px$/.test(raw) ? num(raw) : null;
      };
      const off: string[] = [];
      for (const prop of PROPS) {
        const value = read(prop);
        if (value === null || onScale(value)) continue;
        off.push(`${prop} ${px(value)} (nearest ${px(nearest(value))})`);
      }
      if (off.length)
        problems.push(
          problem(
            path(el),
            "off scale",
            `${path(el)}: ${off.join(", ")}, off the spacing scale`,
          ),
        );
    }
    return { checked, problems, summary: "elements", hover: [] };
  };

  // The first opaque color behind an element, else the canvas.
  const backdropOf = (el: Element): string => {
    for (let node: Element | null = up(el); node; node = up(node)) {
      const color = style(node).backgroundColor;
      if (alpha(color) >= 1) return rgbOf(color);
    }
    const probe = document.createElement("div");
    probe.style.backgroundColor = "Canvas";
    document.body.append(probe);
    const canvas = rgbOf(style(probe).backgroundColor);
    probe.remove();
    return canvas;
  };
  const over = (top: string, under: string): string => {
    const a = channels(top);
    const b = channels(under);
    if (!a || !b) return top;
    const k = a[3] ?? 1;
    return `rgb(${[0, 1, 2].map((i) => (a[i] ?? 0) * k + (b[i] ?? 0) * (1 - k)).join(", ")})`;
  };
  // Read because a control can show focus by its icon's color alone,
  // as a slider thumb's arrow turning blue does.
  const inkOf = (el: SVGElement, s: CSSStyleDeclaration): string => {
    if (!visible(el)) return "transparent";
    // compat: a paint can also be `none` or a gradient's `url()`.
    const isColor = (paint: string): boolean =>
      /^(?!url\()[a-z]+\(/.test(paint);
    const paint = isColor(s.fill) ? s.fill : s.stroke;
    return isColor(paint) && alpha(paint) > 0 ? rgbOf(paint) : "transparent";
  };
  const lookOf = (el: Element, pseudo?: string): RuleLook => {
    const s = style(el, pseudo);
    // invariant: a pseudo-element paints over its element, so its
    // backdrop is the element's fill.
    const backdrop = pseudo
      ? over(rgbOf(style(el).backgroundColor), backdropOf(el))
      : backdropOf(el);
    const shadows =
      s.boxShadow === "none"
        ? []
        : s.boxShadow
            .split(/,(?![^(]*\))/)
            .map((part) => ({
              color: rgbOf(shadowColor(part)),
              inset: /\binset\b/.test(part),
            }))
            .filter((part) => alpha(part.color) > 0);
    return {
      outline: {
        style: s.outlineStyle,
        width: s.outlineStyle === "none" ? 0 : num(s.outlineWidth),
        color: rgbOf(s.outlineColor),
        offset: num(s.outlineOffset) || 0,
      },
      shadows,
      borders: SIDES.map((at) => ({
        width: /none|hidden/.test(side(s, `border-${at}-style`))
          ? 0
          : num(side(s, `border-${at}-width`)),
        color: rgbOf(side(s, `border-${at}-color`)),
      })),
      fill: over(rgbOf(s.backgroundColor), backdrop),
      backdrop,
      ...(el instanceof SVGElement && !pseudo ? { ink: inkOf(el, s) } : {}),
    };
  };

  // A ring can be drawn by the element's ::before or ::after, by a
  // wrapper through `:focus-within`, or by a child, so `focus` reads
  // each. A wrapper counts while it holds no other tab stop, since its
  // ring can then mark only this element; a frame around a form can't.
  // Chromium gives a link with no href tabIndex 0, yet Tab and
  // focus() pass it by.
  const NO_FOCUS = "a:not([href], [tabindex]), area:not([href], [tabindex])";
  const TAB_STOPS =
    "a[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable]";
  const holdsOtherStop = (wrapper: Element, el: Element): boolean =>
    [...wrapper.querySelectorAll(TAB_STOPS)].some(
      (other) =>
        other !== el &&
        !el.contains(other) &&
        (other instanceof HTMLElement || other instanceof SVGElement) &&
        other.tabIndex >= 0 &&
        !other.matches(":disabled") &&
        visible(other),
    );
  const pseudoParts = (el: Element, whose: string): RuleLookPart[] =>
    ["::before", "::after"]
      .filter((pseudo) => {
        const s = style(el, pseudo);
        return s.content !== "none" && s.content !== "normal";
      })
      .map((pseudo) => ({
        who: `${whose}${pseudo}`,
        look: lookOf(el, pseudo),
      }));
  // The wrappers are chosen at rest and kept on the element, so focus
  // reads the same ones even when it shows a stop inside them, as an
  // editor's toolbar does.
  const WRAPS = "data-plautus-wraps";
  const FRAME = "data-plautus-frame";
  const frameOf = (el: Element): number => {
    const known = el.getAttribute(FRAME);
    if (known !== null) return Number(known);
    const id = document.querySelectorAll(`[${FRAME}]`).length;
    el.setAttribute(FRAME, String(id));
    return id;
  };
  const focusLookOf = (el: Element): RuleLook => {
    const parts = pseudoParts(el, "its ");
    const kept = el.getAttribute(WRAPS);
    let wrapper = up(el);
    let depth = 1;
    for (; depth <= 4 && wrapper && !isPage(wrapper); depth++) {
      if (kept === null ? holdsOtherStop(wrapper, el) : depth > Number(kept))
        break;
      const who = depth === 1 ? "its wrapper" : `its wrapper ${depth}`;
      parts.push(
        { who, look: lookOf(wrapper) },
        ...pseudoParts(wrapper, `${who}'s `),
      );
      wrapper = up(wrapper);
    }
    if (kept === null) el.setAttribute(WRAPS, String(depth - 1));
    // invariant: the wrappers past the last kept one, up to the fourth,
    // hold other stops, so they are frames.
    for (let at = 1; depth <= 4 && wrapper && !isPage(wrapper); depth++) {
      parts.push({
        who: at === 1 ? "its frame" : `its frame ${at}`,
        look: lookOf(wrapper),
        frame: frameOf(wrapper),
      });
      at++;
      wrapper = up(wrapper);
    }
    // Capped, since a focusable grid can hold thousands of cells.
    const children = [...el.querySelectorAll("*")].slice(0, 20);
    for (const [at, child] of children.entries())
      parts.push({
        who: at === 0 ? "its child" : `its child ${at + 1}`,
        look: lookOf(child),
      });
    return { ...lookOf(el), parts };
  };

  const marked = (id: number): Element | null =>
    all(document.body).find(
      (node) => node.getAttribute("data-plautus-mark") === String(id),
    ) ?? null;
  // Keyed by place among all the parent's children, so a sibling a
  // state shows or hides doesn't shift the others' keys.
  const siblingsOf = (el: Element): RuleBox[] => {
    const root = el.getRootNode();
    const kids =
      el.parentElement?.children ??
      (root instanceof ShadowRoot ? root.children : []);
    return [...kids]
      .map((other, at) => ({ other, at }))
      .filter(({ other }) => other !== el && !skipped(other))
      .map(({ other, at }) => ({
        key: String(at),
        path: path(other),
        box: boxOf(other),
      }));
  };

  // Marks every control in the scope, shown or not, and each one's
  // ancestors, because `touch` forces hover on those ancestors and
  // asks which controls only that hover shows.
  const touchMarks = (): RuleResult => {
    const byEl = new Map<Element, number>();
    const marks: RuleMark[] = [];
    const markOf = (el: Element, ancestors?: readonly number[]): number => {
      const existing = byEl.get(el);
      if (existing !== undefined) {
        if (ancestors !== undefined) {
          const prior = marks[existing];
          if (prior !== undefined) marks[existing] = { ...prior, ancestors };
        }
        return existing;
      }
      const id = marks.length;
      byEl.set(el, id);
      el.setAttribute("data-plautus-mark", String(id));
      marks.push({
        id,
        path: path(el),
        box: boxOf(el),
        siblings: [],
        look: null,
        shown: shown(el),
        ...(ancestors === undefined ? {} : { ancestors }),
        row: 0,
        rtl: rtl(el),
        field: false,
      });
      return id;
    };
    // Each hidden control costs a hover forced on its every ancestor,
    // so `max` can cap how many are probed, as Tab stops are for `focus`.
    const candidates = touchControls();
    const allHidden = candidates.filter((el) => !shown(el));
    const hidden = allHidden.slice(0, request.max);
    const probed = new Set(hidden);
    const found = candidates.filter((el) => shown(el) || probed.has(el));
    const chains = new Map<Element, readonly number[]>();
    for (const el of hidden) {
      const chain: number[] = [];
      let parent = up(el);
      while (parent !== null && !isPage(parent)) {
        chain.push(markOf(parent));
        parent = up(parent);
      }
      chains.set(el, chain);
    }
    for (const el of found) markOf(el, chains.get(el) ?? []);
    return {
      checked: found.length,
      problems: [],
      summary: "controls",
      hover: [],
      marks,
      past: allHidden.length - hidden.length,
    };
  };

  // Tab can't leave an open modal dialog, so while one is open the
  // stops behind it are out of a keyboard user's reach. The last open
  // one in the document is taken as the top, as a nested modal is.
  const openModal = (): Element | null =>
    all(document.body)
      .filter(
        (el) =>
          (el.matches('[aria-modal="true"]') ||
            (el instanceof HTMLDialogElement && el.matches(":modal"))) &&
          usable(el),
      )
      .at(-1) ?? null;

  // A second mark beside `data-plautus-mark`, since a dialog can be a
  // Tab stop too: `seen` on one shown before the trigger was pressed,
  // which the trigger can't have opened, and `open` on the one it did.
  const DIALOG = "data-plautus-dialog";
  const DIALOGS = 'dialog[open], [role="dialog"], [role="alertdialog"]';
  // A dialog behind which this many controls take focus fails as
  // surely as one behind which all do, so the sample stops here.
  const BEHIND_SAMPLE = 50;
  // A wheel scrolls within a few frames, so a page that hasn't moved
  // by then is held still.
  const WHEEL_FRAMES = 10;
  const dialogTimeoutMs = request.timeoutMs ?? 1000;
  const nothing = (): RuleResult => ({
    checked: 0,
    problems: [],
    summary: "",
    hover: [],
  });
  const isOpen = (el: Element): boolean =>
    el.isConnected && visible(el) && hasArea(el.getBoundingClientRect());
  const openedDialog = (): Element | null =>
    all(document.body).find((el) => el.getAttribute(DIALOG) === "open") ?? null;
  // Through open shadow roots, since a web component's dialog holds
  // focus inside its own tree; the page itself is no element.
  const focusedEl = (): Element | null => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el && !isPage(el) ? el : null;
  };
  const tabStop = (el: Element): boolean =>
    (el instanceof HTMLElement || el instanceof SVGElement) &&
    el.tabIndex >= 0 &&
    !el.matches(NO_FOCUS) &&
    !el.matches(":disabled") &&
    visible(el);
  const dialogRead = (dialog: Element | null): RuleDialog => {
    const focused = focusedEl();
    const trigger = marked(0);
    return {
      path: dialog ? path(dialog) : "",
      shown: dialog !== null && isOpen(dialog),
      stops: 0,
      start: -1,
      close: -1,
      focus: focused ? path(focused) : null,
      inside:
        dialog !== null && focused !== null && containsUp(dialog, focused),
      onTrigger:
        trigger !== null && focused !== null && containsUp(trigger, focused),
      triggerShown: trigger !== null && trigger.isConnected && visible(trigger),
      behind: 0,
      reachable: [],
      scroll: null,
      moved: 0,
    };
  };

  // The trigger is mark 0, so `focus` and `active` find it, and every
  // dialog shown now is seen, since the trigger can't have opened it.
  const dialogMarks = (): RuleResult => {
    for (const el of all(document.body))
      if (el.matches(DIALOGS) && isOpen(el)) el.setAttribute(DIALOG, "seen");
    const [trigger] = roots;
    if (roots.length !== 1 || !trigger)
      return { ...nothing(), checked: roots.length };
    trigger.setAttribute("data-plautus-mark", "0");
    return {
      ...nothing(),
      checked: 1,
      marks: [
        {
          id: 0,
          path: path(trigger),
          box: boxOf(trigger),
          siblings: [],
          look: null,
          row: 0,
          rtl: rtl(trigger),
          field: false,
        },
      ],
    };
  };

  // A frame at a time, each wait capped, since a dialog and the focus
  // it takes often arrive a frame or a transition after the key. Of
  // several, the outermost last in the document is taken, since that
  // one is on top. Its Tab stops are marked 1 and up, and where focus
  // landed and the control `close` names too, so later steps find them.
  const dialogOpened = async (): Promise<RuleResult> => {
    let deadline = realNow() + dialogTimeoutMs;
    let dialog: Element | null;
    for (;;) {
      const found = all(document.body).filter(
        (el) => el.matches(DIALOGS) && !el.hasAttribute(DIALOG) && isOpen(el),
      );
      dialog =
        found
          .filter(
            (el) =>
              !found.some((other) => other !== el && containsUp(other, el)),
          )
          .at(-1) ?? null;
      if (dialog || realNow() >= deadline) break;
      await nextFrame();
    }
    if (!dialog) return { ...nothing(), dialog: dialogRead(null) };
    dialog.setAttribute(DIALOG, "open");
    deadline = realNow() + dialogTimeoutMs;
    while (!dialogRead(dialog).inside && realNow() < deadline)
      await nextFrame();
    const stops = all(dialog).filter(
      (el) => tabStop(el) && !closestUp(el, "[inert]"),
    );
    for (const [at, el] of stops.entries())
      el.setAttribute("data-plautus-mark", String(at + 1));
    let next = stops.length + 1;
    const markOf = (el: Element): number => {
      const known = el.getAttribute("data-plautus-mark");
      if (known !== null) return Number(known);
      el.setAttribute("data-plautus-mark", String(next));
      return next++;
    };
    const read = dialogRead(dialog);
    const focused = focusedEl();
    const start = read.inside && focused ? markOf(focused) : -1;
    const selector = request.close;
    let close = -1;
    if (selector !== undefined) {
      const within = (root: Element): Element | undefined =>
        all(root).find((el) => el.matches(selector) && visible(el));
      const control = within(dialog) ?? within(document.body);
      if (control) close = markOf(control);
    }
    return {
      ...nothing(),
      checked: 1,
      dialog: { ...read, stops: stops.length, start, close },
    };
  };

  // Samples the controls outside the dialog: each must be inert,
  // aria-hidden up its ancestry, or outside a modal <dialog> on top,
  // or a keyboard or a screen reader still reaches it. Also reads
  // where a wheel over the page behind lands, outside the dialog.
  const dialogBehind = (): RuleResult => {
    const dialog = openedDialog();
    const read = dialogRead(dialog);
    if (!dialog) return { ...nothing(), dialog: read };
    const modal =
      [...document.querySelectorAll("dialog")]
        .filter((el) => el.matches(":modal"))
        .at(-1) ?? null;
    const blocked = (el: Element): boolean =>
      closestUp(el, "[inert]") !== null ||
      closestUp(el, '[aria-hidden="true"]') !== null ||
      (modal !== null && !containsUp(modal, el));
    const sample = all(document.body)
      .filter(
        (el) =>
          tabStop(el) && !containsUp(dialog, el) && !containsUp(el, dialog),
      )
      .slice(0, BEHIND_SAMPLE);
    const scroller = document.scrollingElement ?? document.documentElement;
    const room = scroller.scrollHeight - scroller.clientHeight;
    const box = dialog.getBoundingClientRect();
    const corners: readonly (readonly [number, number])[] = [
      [8, 8],
      [8, innerHeight - 8],
      [innerWidth - 24, 8],
      [innerWidth - 24, innerHeight - 8],
    ];
    const [x, y] = corners.find(
      ([cx, cy]) =>
        cx < box.left || cx > box.right || cy < box.top || cy > box.bottom,
    ) ?? [innerWidth / 2, innerHeight / 2];
    return {
      ...nothing(),
      dialog: {
        ...read,
        behind: sample.length,
        reachable: sample.filter((el) => !blocked(el)).map(path),
        scroll:
          room > 1
            ? {
                top: scroller.scrollTop,
                left: scroller.scrollLeft,
                x,
                y,
                dy: scroller.scrollTop < room - 1 ? 1 : -1,
              }
            : null,
      },
    };
  };

  // A few frames, since a wheel lands within them; once the document
  // moved, it settles before it goes back, so a smooth scroll still
  // running can't carry it off again.
  const dialogScrolled = async (): Promise<RuleResult> => {
    const scroller = document.scrollingElement ?? document.documentElement;
    const from = request.scrolledFrom ?? {
      top: scroller.scrollTop,
      left: scroller.scrollLeft,
    };
    const moved = (): number =>
      Math.abs(scroller.scrollTop - from.top) +
      Math.abs(scroller.scrollLeft - from.left);
    const deadline = realNow() + dialogTimeoutMs;
    for (
      let frame = 0;
      frame < WHEEL_FRAMES && moved() === 0 && realNow() < deadline;
      frame++
    )
      await nextFrame();
    let last = moved();
    if (last > 0) {
      for (;;) {
        await nextFrame();
        const now = moved();
        if (now === last || realNow() >= deadline) break;
        last = now;
      }
      last = moved();
      scroller.scrollTo({
        top: from.top,
        left: from.left,
        behavior: "instant",
      });
    }
    return {
      ...nothing(),
      dialog: { ...dialogRead(openedDialog()), moved: last },
    };
  };

  // Focus comes back to the trigger, or, once the trigger is gone, to
  // any element in the page, often a frame or a transition after the
  // dialog closes, so both are waited for.
  const dialogClosed = async (): Promise<RuleResult> => {
    const dialog = openedDialog();
    let deadline = realNow() + dialogTimeoutMs;
    while (dialog && isOpen(dialog) && realNow() < deadline) await nextFrame();
    if (dialog && isOpen(dialog))
      return { ...nothing(), dialog: dialogRead(dialog) };
    const back = (): boolean => {
      const read = dialogRead(dialog);
      return read.triggerShown ? read.onTrigger : read.focus !== null;
    };
    deadline = realNow() + dialogTimeoutMs;
    while (!back() && realNow() < deadline) await nextFrame();
    return { ...nothing(), dialog: dialogRead(dialog) };
  };

  // Numbers the elements a stepped rule holds, so later steps find them
  // again: for `states` the scope's elements and the controls in them;
  // for `focus` and `order` what Tab reaches in the scope, up to `max`
  // when it is set.
  const markAll = (): RuleResult => {
    if (request.rule === "touch") return touchMarks();
    if (request.rule === "dialog") return dialogMarks();
    const tabbable = request.rule === "focus" || request.rule === "order";
    if (tabbable && document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    const modal = tabbable ? openModal() : null;
    const stops = tabbable
      ? inOrder(roots.flatMap((root) => all(root))).filter(
          (el) =>
            (el instanceof HTMLElement || el instanceof SVGElement) &&
            el.tabIndex >= 0 &&
            !el.matches(NO_FOCUS) &&
            usable(el) &&
            (modal === null || containsUp(modal, el)),
        )
      : [];
    const els = tabbable ? stops.slice(0, request.max) : controls();
    const marks: RuleMark[] = els.map((el, id) => {
      el.setAttribute("data-plautus-mark", String(id));
      const s = style(el);
      const line = num(s.lineHeight) || num(s.fontSize) * 1.2;
      return {
        id,
        path: path(el),
        box: boxOf(el),
        siblings: siblingsOf(el),
        look:
          request.rule === "focus"
            ? focusLookOf(el)
            : tabbable
              ? lookOf(el)
              : null,
        row: line / 2,
        rtl: rtl(el),
        field: el.matches(
          "textarea, select, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=image], [type=file], [type=range], [type=color])",
        ),
      };
    });
    return {
      checked: marks.length,
      problems: [],
      summary: "elements",
      hover: [],
      marks,
      past: tabbable ? stops.length - els.length : 0,
    };
  };

  const runStep = (now: RuleStep): RuleResult => {
    const empty: RuleResult = {
      checked: 0,
      problems: [],
      summary: "",
      hover: [],
    };
    switch (now) {
      case "frame":
      case "opened":
      case "scrolled":
      case "closed":
        return empty;
      case "within":
        return { ...empty, dialog: dialogRead(openedDialog()) };
      case "behind":
        return dialogBehind();
      case "mark":
        return markAll();
      case "focus": {
        const el = marked(request.id ?? 0);
        if (el instanceof HTMLElement || el instanceof SVGElement) el.focus();
        return empty;
      }
      case "rects": {
        // A transition would show the state halfway, so it ends first.
        finishTransitions();
        const el = marked(request.id ?? 0);
        if (!el) return empty;
        return {
          ...empty,
          boxes: [
            { key: "self", path: path(el), box: boxOf(el) },
            ...siblingsOf(el),
          ],
        };
      }
      case "shown":
      case "focusShown": {
        // A transition would show the element halfway, so it ends first.
        finishTransitions();
        if (request.id === undefined)
          return {
            ...empty,
            boxes: all(document.body)
              .filter((el) => el.hasAttribute("data-plautus-mark") && shown(el))
              .map((el) => ({
                key: el.getAttribute("data-plautus-mark") ?? "",
                path: "",
                box: boxOf(el),
              })),
          };
        const el = marked(request.id);
        if (!el) return empty;
        let reachable = true;
        if (now === "focusShown") {
          if (el instanceof HTMLElement || el instanceof SVGElement) el.focus();
          // Focus starts its own transitions, such as a fade in on
          // :focus-within, which must end before the element is read.
          finishTransitions();
          reachable = document.activeElement === el;
        }
        const isShown = reachable && shown(el);
        const result: RuleResult = {
          ...empty,
          boxes: [
            {
              key: "self",
              path: path(el),
              box: isShown
                ? boxOf(el)
                : { left: 0, right: 0, top: 0, bottom: 0 },
            },
          ],
        };
        if (now === "focusShown" && el instanceof HTMLElement) el.blur();
        return result;
      }
      case "active": {
        // A ring that fades in is read as it ends, not partway.
        finishTransitions();
        let el = document.activeElement;
        while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
        if (!el || isPage(el)) return { ...empty, active: null };
        const { names, tested, cover } = coversSeen(el);
        return {
          ...empty,
          active: {
            id: Number(el.getAttribute("data-plautus-mark") ?? "-1"),
            path: path(el),
            look: request.rule === "focus" ? focusLookOf(el) : lookOf(el),
            coveredBy:
              tested > 0 && names.length === tested
                ? cover
                  ? path(cover)
                  : "nothing the pointer reaches"
                : null,
          },
        };
      }
      case "boxes": {
        // The nodes a layout snapshot holds, else every element.
        const parity = roots.flatMap((root) =>
          all(root).filter((node) => node.hasAttribute("data-plautus")),
        );
        const els = (
          parity.length > 0 ? parity : roots.flatMap((root) => all(root))
        ).filter((el) => !skipped(el));
        const counts = new Map<string, number>();
        const boxes = els.map((el) => {
          const at = path(el);
          const n = counts.get(at) ?? 0;
          counts.set(at, n + 1);
          return { key: `${at} ${n}`, path: at, box: boxOf(el) };
        });
        return { ...empty, checked: boxes.length, boxes };
      }
      case "clear":
        for (const el of all(document.body))
          for (const name of ["data-plautus-mark", WRAPS, FRAME, DIALOG])
            if (el.hasAttribute(name)) el.removeAttribute(name);
        if (
          (request.rule === "focus" || request.rule === "order") &&
          document.activeElement instanceof HTMLElement
        )
          document.activeElement.blur();
        finishTransitions();
        return empty;
    }
  };

  // Focuses up to 3 other stops a frame holds, each as a keyboard
  // would, and reads the frame and the stop, so `focus` can tell a
  // ring of one stop's from a frame around several.
  const frameLooks = async (): Promise<RuleResult> => {
    const result: RuleResult = {
      checked: 0,
      problems: [],
      summary: "",
      hover: [],
    };
    const frame = all(document.body).find(
      (node) => node.getAttribute(FRAME) === String(request.id ?? -1),
    );
    const own = marked(request.mark ?? -1);
    if (!frame || !own) return { ...result, looks: [] };
    const others = [...frame.querySelectorAll(TAB_STOPS)]
      .filter(
        (other): other is HTMLElement | SVGElement =>
          other !== own &&
          !own.contains(other) &&
          (other instanceof HTMLElement || other instanceof SVGElement) &&
          other.tabIndex >= 0 &&
          !other.matches(NO_FOCUS) &&
          usable(other),
      )
      .slice(0, 3);
    const looks: { frame: RuleLook; rest: RuleLook; on: RuleLook }[] = [];
    for (const other of others) {
      const rest = lookOf(other);
      other.focus({ focusVisible: true });
      // A framework sets a focused class on its next update.
      await nextFrame();
      await nextFrame();
      finishTransitions();
      looks.push({ frame: lookOf(frame), rest, on: lookOf(other) });
      other.blur();
    }
    finishTransitions();
    return { ...result, looks };
  };

  if (request.step === "frame") return frameLooks();
  if (request.step === "opened") return dialogOpened();
  if (request.step === "scrolled") return dialogScrolled();
  if (request.step === "closed") return dialogClosed();
  if (request.step) return runStep(request.step);

  const runResting = async (rule: RuleName): Promise<RuleResult> => {
    switch (rule) {
      case "aligned":
        return checkAligned();
      case "pitch":
        return checkPitch();
      case "fits":
        return checkFits();
      case "borders":
        return checkBorders();
      case "overflow":
        return checkOverflow();
      case "ring":
        return checkRing();
      case "clickable":
        return checkOccluded();
      case "tokens":
        return checkTokens();
      case "spacing":
        return checkSpacing();
      case "proximity":
        return checkProximity();
      case "target":
        return checkTarget();
      case "readable":
        return checkReadable();
      case "scroll":
        return checkScroll();
      case "images":
        return checkImages();
      case "motion":
        return checkMotion();
      case "contrast":
        return checkContrast();
      case "tabular":
        return checkTabular();
      case "icons":
        return checkIcons();
      case "breaks":
        return checkBreaks();
      case "collide":
        return checkCollide();
      case "nearly":
        return checkNearly();
      case "shift":
        return checkShift();
      case "axe":
      case "states":
      case "focus":
      case "still":
      case "order":
      case "touch":
      case "feedback":
      case "dialog":
        throw new Error(`plautus: ${rule} runs in steps`);
    }
  };

  if (!request.jobs) return runResting(request.rule);
  let checked = 0;
  let summary = "";
  const problems: RuleProblem[] = [];
  const hover: RuleHover[] = [];
  const outcomes: { checked: number; summary: string; past: number }[] = [];
  for (const job of request.jobs) {
    request = job;
    tolerance = job.tolerance;
    unstableId = pattern(job.unstableIds);
    unstableClass = pattern(job.unstableClasses);
    const result = await runResting(job.rule);
    checked += result.checked;
    if (summary === "") summary = result.summary;
    outcomes.push({
      checked: result.checked,
      summary: result.summary,
      past: result.past ?? 0,
    });
    for (const entry of result.hover)
      hover.push({ ...entry, problem: { ...entry.problem, rule: job.rule } });
    for (const problem of result.problems)
      problems.push({ ...problem, rule: job.rule });
  }
  return { checked, problems, summary, hover, outcomes };
}
