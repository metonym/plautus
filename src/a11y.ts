// The accessibility pieces: WCAG contrast for two colors or for one
// element over its backdrop, the axe sweep behind the axe rule, and
// the aria template matcher. Contrast is WCAG 2 relative luminance: a
// translucent foreground composites over the background, a translucent
// background is unknown.

import { basename } from "node:path";

import {
  ACCEPT,
  baselineFailure,
  type BaselineOptions,
  isNamedBaseline,
  type NamedBaseline,
  settleBaseline,
  shownPath,
  writeFileAtomic,
} from "./baseline.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import {
  type Failure,
  failureMessage,
  messagePaint,
  type Paint,
} from "./message.ts";
import { aligned, MEASURE, truncateWords } from "./terminal.ts";

type Rgba = readonly [number, number, number, number];

const RGB_FUNCTION = /^rgba?\(\s*([^)]*)\)$/i;
const SRGB_FUNCTION = /^color\(\s*srgb\s+([^)]*)\)$/i;
const COLOR_PARTS = /\s*[,/]\s*|\s+/;

// A `color(srgb)` number is of 1, so it scales by 255; a percentage is
// of 255 in either.
function channelOf(part: string | undefined, scale: number): number {
  if (part === undefined) return Number.NaN;
  return part.endsWith("%")
    ? (Number.parseFloat(part) * 255) / 100
    : Number.parseFloat(part) * scale;
}

// `rgb()` and `color(srgb)` are read here, since `Bun.color` rounds
// each channel to a byte, and a composited color (12.5, 100.25) is
// off by up to 0.4% of its ratio. Alpha is 0 to 255, as Bun.color's.
function exactRgba(value: string): Rgba | undefined {
  const rgb = RGB_FUNCTION.exec(value);
  const srgb = rgb ? undefined : SRGB_FUNCTION.exec(value);
  const body = rgb?.[1] ?? srgb?.[1];
  if (body === undefined) return undefined;
  const parts = body.trim().split(COLOR_PARTS);
  const scale = rgb ? 1 : 255;
  const alphaPart = parts[3];
  const alpha =
    alphaPart === undefined
      ? 1
      : alphaPart.endsWith("%")
        ? Number.parseFloat(alphaPart) / 100
        : Number.parseFloat(alphaPart);
  const color: Rgba = [
    channelOf(parts[0], scale),
    channelOf(parts[1], scale),
    channelOf(parts[2], scale),
    Math.min(1, Math.max(0, alpha)) * 255,
  ];
  if (parts.length > 4 || !color.every(Number.isFinite)) return undefined;
  return color;
}

function rgba(value: string): Rgba | undefined {
  const exact = exactRgba(value.trim());
  if (exact) return exact;
  const color = Bun.color(value, "[rgba]");
  if (!color) return undefined;
  return [color[0], color[1], color[2], color[3]];
}

function luminance(color: readonly number[]): number {
  const linear = color.map((component) => {
    const scaled = (component ?? 0) / 255;
    return scaled <= 0.03928
      ? scaled / 12.92
      : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  const [r = 0, g = 0, b = 0] = linear;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG 2 contrast for two color strings. A translucent
 * foreground composites over the background; a
 * translucent background gives undefined.
 */
export function contrastRatio(fg: string, bg: string): number | undefined {
  const foreground = rgba(fg);
  const background = rgba(bg);
  if (!foreground || !background || background[3] < 255) return undefined;
  const alpha = foreground[3] / 255;
  const mixed = [0, 1, 2].map(
    (index) =>
      (foreground[index] ?? 0) * alpha + (background[index] ?? 0) * (1 - alpha),
  );
  const [high = 0, low = 0] = [luminance(mixed), luminance(background)].sort(
    (a, b) => b - a,
  );
  return (high + 0.05) / (low + 0.05);
}

/** The slice of a page the a11y gates need. */
export interface A11yPage {
  evaluate<R, A = undefined>(
    fn: ((arg: A) => R) | string,
    arg?: A,
  ): Promise<Awaited<R>>;
  emulateMedia(options: {
    readonly media?: "screen" | "print" | null;
    readonly colorScheme?: "light" | "dark" | "no-preference" | null;
    readonly reducedMotion?: "reduce" | "no-preference" | null;
    readonly forcedColors?: "active" | "none" | null;
    readonly contrast?: "more" | "no-preference" | null;
  }): Promise<void>;
  ariaSnapshot?(options?: { readonly timeout?: number }): Promise<string>;
}

/** Options for `contrastOf`, and for `toHaveContrast` on a locator. */
export interface ContrastOfOptions {
  /**
   * The color property to read, such as `fill`, `stroke`,
   * `border-top-color`, or `background-color`. Default `color`,
   * which is held to the text ratio for its size; any other
   * property to the non-text ratio, 3:1.
   */
  readonly property?: string;
  /** A pseudo-element to read the property from, such as `::before`. */
  readonly pseudo?: string;
}

/** The slice of a locator `contrastOf` needs: one evaluate. */
export interface ContrastLocator {
  evaluate<R, A>(
    fn: (element: Element, arg: A) => R,
    arg: A,
  ): Promise<Awaited<R>>;
}

// The page sends colors, not a ratio, since the ratio is computed here
// at full precision and the message shows both colors.
interface ContrastReading {
  readonly fg: string;
  readonly bg: string;
  readonly reason?: string;
  readonly fontSizePx: number;
  readonly fontWeight: number;
}

// Page side, self-contained since it is sent as source. Each box from
// the element (or its pseudo-element) up to the root is a layer: its
// background color, and its opacity, which fades the box and all it
// holds over what is below, as the browser paints a group. The color
// paints inside the innermost box. The backdrop is the same paint with
// the color left out, so a color the element hides (opacity 0, fill
// none) reads as the backdrop, a ratio of 1.
function contrastInPage(
  element: Element,
  arg: { readonly property: string; readonly pseudo: string | null },
): ContrastReading {
  type Color = [number, number, number, number];
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const part = (value: string | undefined, scale: number): number => {
    if (value === undefined) return Number.NaN;
    return value.endsWith("%")
      ? (Number.parseFloat(value) * 255) / 100
      : Number.parseFloat(value) * scale;
  };
  // rgb() and color(srgb) keep their fractions; anything else the
  // canvas converts, to bytes.
  const parse = (value: string): Color | undefined => {
    const text = value.trim();
    if (text === "none" || text === "transparent") return [0, 0, 0, 0];
    if (text.startsWith("url(")) return undefined;
    const exact =
      /^rgba?\(\s*([^)]*)\)$/i.exec(text) ??
      /^color\(\s*srgb\s+([^)]*)\)$/i.exec(text);
    if (exact) {
      const scale = text.startsWith("color") ? 255 : 1;
      const parts = (exact[1] ?? "").trim().split(/\s*[,/]\s*|\s+/);
      const alpha = parts[3];
      const color: Color = [
        part(parts[0], scale),
        part(parts[1], scale),
        part(parts[2], scale),
        alpha === undefined
          ? 1
          : alpha.endsWith("%")
            ? Number.parseFloat(alpha) / 100
            : Number.parseFloat(alpha),
      ];
      if (color.every(Number.isFinite)) return color;
    }
    if (!ctx) return undefined;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = text;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, (data[3] ?? 0) / 255];
  };
  const over = (top: Color, below: Color): Color => [
    top[0] * top[3] + below[0] * (1 - top[3]),
    top[1] * top[3] + below[1] * (1 - top[3]),
    top[2] * top[3] + below[2] * (1 - top[3]),
    1,
  ];
  const mix = (inner: Color, under: Color, opacity: number): Color => [
    inner[0] * opacity + under[0] * (1 - opacity),
    inner[1] * opacity + under[1] * (1 - opacity),
    inner[2] * opacity + under[2] * (1 - opacity),
    1,
  ];
  interface Box {
    readonly bg: Color;
    readonly opacity: number;
    readonly image: boolean;
  }
  const own = getComputedStyle(element, arg.pseudo);
  const styles: CSSStyleDeclaration[] = [own];
  if (arg.pseudo !== null) styles.push(getComputedStyle(element));
  for (let node = element.parentElement; node; node = node.parentElement) {
    styles.push(getComputedStyle(node));
  }
  const fontSizePx = Number.parseFloat(own.fontSize);
  const weight = Number.parseFloat(own.fontWeight);
  const fontWeight = Number.isNaN(weight) ? 400 : weight;
  const raw = own.getPropertyValue(arg.property);
  const parsed = parse(raw);
  const fail = (reason: string): ContrastReading => ({
    fg: raw,
    bg: "unknown",
    reason,
    fontSizePx,
    fontWeight,
  });
  if (parsed === undefined) return fail(`${arg.property} is ${raw}`);
  // SVG paint fades by its own opacity too, so a half fill-opacity
  // counts as half alpha.
  const paintOpacity =
    arg.property === "fill" || arg.property === "stroke"
      ? Number.parseFloat(own.getPropertyValue(`${arg.property}-opacity`))
      : 1;
  const fg: Color = [
    parsed[0],
    parsed[1],
    parsed[2],
    parsed[3] * (Number.isFinite(paintOpacity) ? paintOpacity : 1),
  ];
  // Outermost first. The innermost box's own background is the color
  // itself when that is the property read, so it is left out.
  const boxes: Box[] = styles
    .map((style, index): Box => {
      const layer =
        index === 0 && arg.property === "background-color"
          ? undefined
          : parse(style.backgroundColor);
      const opacity = Number.parseFloat(style.opacity);
      return {
        bg: layer ?? [0, 0, 0, 0],
        opacity: Number.isFinite(opacity) ? opacity : 1,
        image: style.backgroundImage !== "none",
      };
    })
    .reverse();
  // Paint below the innermost opaque box with no fade above it never
  // shows, so a background image there doesn't matter.
  let start = 0;
  for (let index = 0; index < boxes.length; index++) {
    const box = boxes[index];
    if (box === undefined || box.opacity < 1) break;
    if (box.bg[3] >= 1) start = index;
  }
  if (boxes.slice(start).some((box) => box.image))
    return fail("background image");
  const paint = (color: Color): Color => {
    const render = (index: number, under: Color): Color => {
      const box = boxes[index];
      if (box === undefined) return over(color, under);
      const inner = render(index + 1, over(box.bg, under));
      return mix(inner, under, box.opacity);
    };
    return render(start, [255, 255, 255, 1]);
  };
  const text = (color: Color): string =>
    `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
  return {
    fg: text(paint(fg)),
    bg: text(paint([0, 0, 0, 0])),
    fontSizePx,
    fontWeight,
  };
}

async function readContrastOf(
  locator: ContrastLocator,
  options: ContrastOfOptions,
): Promise<ContrastReading> {
  return locator.evaluate(contrastInPage, {
    property: options.property ?? "color",
    pseudo: options.pseudo ?? null,
  });
}

/**
 * The WCAG 2 contrast of one element's color against the backdrop a
 * viewer sees behind it, at full precision: `property` (default
 * `color`) of the element, or of its `pseudo`-element, composited
 * over every background up to the first opaque one, each box's
 * opacity applied, then the white canvas. Undefined when a
 * background image shows behind it, or the paint is a gradient.
 */
export async function contrastOf(
  locator: ContrastLocator,
  options: ContrastOfOptions = {},
): Promise<number | undefined> {
  const reading = await readContrastOf(locator, options);
  return reading.reason === undefined
    ? contrastRatio(reading.fg, reading.bg)
    : undefined;
}

/** An axe violation with its nodes. */
export interface AxeViolation {
  readonly id: string;
  readonly impact?: string | null;
  readonly description: string;
  readonly help: string;
  readonly helpUrl: string;
  readonly nodes: readonly {
    readonly html: string;
    readonly target: readonly unknown[];
    readonly failureSummary?: string;
  }[];
}

/** What one axe sweep found. */
interface AxeReport {
  readonly violations: readonly AxeViolation[];
  readonly passes: readonly AxeViolation[];
  readonly incomplete: readonly AxeViolation[];
  readonly measuredMs: number;
  readonly pass: boolean;
  /** True when axe-core wasn't installed and `allowMissing` let it pass. */
  readonly missing: boolean;
}

/** Options for a sweep. */
export interface AxeSweepOptions {
  /** Run only rules with these tags, such as `wcag2aa`. */
  readonly tags?: readonly string[];
  /** Run only these rule ids. */
  readonly runOnly?: readonly string[];
  /** Sweep only under these selectors, as `AxeBuilder.include`. */
  readonly include?: string | readonly string[];
  /** Leave out what is under these selectors, as `AxeBuilder.exclude`. */
  readonly exclude?: string | readonly string[];
  /** Skip these rule ids, as `AxeBuilder.disableRules`. */
  readonly disableRules?: readonly string[];
  /**
   * Pass, marked `missing`, when the project has no axe-core.
   * Off by default, so a sweep that can't run fails.
   */
  readonly allowMissing?: boolean;
}

function isAxeMissing(error: unknown): boolean {
  return (
    isRecord(error) &&
    (error["code"] === "ST_AXE_MISSING" ||
      (error instanceof Error && error.message.includes("axe-core")))
  );
}

// Runs axe-core on the page through statius's `AxeBuilder`, which
// loads axe-core from the project, and reports the violations with
// the measured time. `include`, `exclude`, and `disableRules` scope
// it as `AxeBuilder`'s methods of those names do. Without axe-core
// installed it throws, unless `allowMissing` is set, so a gate that
// can't run never passes.
export async function runAxeSweep(
  page: Pick<A11yPage, "evaluate">,
  options: AxeSweepOptions = {},
): Promise<AxeReport> {
  const started = performance.now();
  // Loaded on first use: only callers that sweep pay for it.
  const { AxeBuilder } = await import("statius/axe");
  const builder = new AxeBuilder({ page });
  if (options.tags !== undefined && options.tags.length > 0)
    builder.withTags(options.tags);
  if (options.runOnly !== undefined && options.runOnly.length > 0)
    builder.withRules(options.runOnly);
  for (const selector of [options.include ?? []].flat())
    builder.include(selector);
  for (const selector of [options.exclude ?? []].flat())
    builder.exclude(selector);
  if (options.disableRules !== undefined && options.disableRules.length > 0)
    builder.disableRules(options.disableRules);
  let results: Awaited<ReturnType<typeof builder.analyze>>;
  try {
    results = await builder.analyze();
  } catch (error) {
    if (!isAxeMissing(error)) throw error;
    if (options.allowMissing !== true)
      throw new Error(
        "plautus: the axe sweep needs axe-core: bun add -d axe-core, or pass { allowMissing: true }",
        { cause: error },
      );
    return {
      violations: [],
      passes: [],
      incomplete: [],
      measuredMs: performance.now() - started,
      pass: true,
      missing: true,
    };
  }
  return {
    violations: results.violations,
    passes: results.passes,
    incomplete: results.incomplete,
    measuredMs: performance.now() - started,
    pass: results.violations.length === 0,
    missing: false,
  };
}

/** One aria YAML node. */
export interface AriaNode {
  readonly role: string;
  readonly name: string;
  readonly attrs: Readonly<Record<string, string | true>>;
  readonly children: readonly (AriaNode | string)[];
}

const TEMPLATE_LINE =
  /^- (?:(text): (.*)|([a-z]+)(?: ("(?:[^"\\]|\\.)*"|\/(?:[^/\\]|\\.)*\/[a-z]*))?((?: \[[^\]]+\])*)):?$/;
const TEMPLATE_ATTR = /\[([a-z]+)(?:=([^\]]+))?\]/g;
const REGEX_LITERAL = /^\/(.*)\/([a-z]*)$/;

interface RawTemplate {
  // The source line, trimmed, for a failure to quote.
  line: string;
  role?: string;
  name?: string | RegExp;
  text?: string | RegExp;
  attrs: Record<string, string | true>;
  children: RawTemplate[];
}

function parseNameMatch(raw: string): string | RegExp {
  const regex = REGEX_LITERAL.exec(raw);
  if (regex) {
    const source = regex[1] ?? "";
    const flags = regex[2] ?? "";
    return new RegExp(source, flags);
  }
  if (raw.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : raw;
    } catch {
      return raw.replace(/^"|"$/g, "");
    }
  }
  return raw;
}

function parseTemplateLine(line: string): RawTemplate {
  const match = TEMPLATE_LINE.exec(line.trim());
  if (!match) throw new Error(`unsupported aria template line: ${line.trim()}`);
  const node: RawTemplate = { line: line.trim(), attrs: {}, children: [] };
  if (match[1]) {
    node.text = parseNameMatch(match[2] ?? "");
  } else {
    if (match[3] !== undefined) node.role = match[3];
    if (match[4]) node.name = parseNameMatch(match[4]);
    const attrsText = match[5] ?? "";
    for (const attr of attrsText.matchAll(TEMPLATE_ATTR)) {
      const key = attr[1];
      if (!key) continue;
      node.attrs[key] = attr[2] ?? true;
    }
  }
  return node;
}

function parseTemplate(source: string): RawTemplate[] {
  const lines = source.split("\n").filter((line) => line.trim());
  if (lines.length === 0) return [];
  const base = Math.min(
    ...lines.map((line) => line.length - line.trimStart().length),
  );
  interface Frame {
    indent: number;
    node: RawTemplate;
  }
  const root: RawTemplate = { line: "", attrs: {}, children: [] };
  const stack: Frame[] = [{ indent: -1, node: root }];
  for (const line of lines) {
    const indent = line.length - line.trimStart().length - base;
    const node = parseTemplateLine(line);
    let top = stack.at(-1);
    while (top && top.indent >= indent) {
      stack.pop();
      top = stack.at(-1);
    }
    (top ?? { node: root }).node.children.push(node);
    stack.push({ indent, node });
  }
  return root.children;
}

function toAriaNode(node: RawTemplate): AriaNode | string {
  if (node.text !== undefined) {
    return typeof node.text === "string" ? node.text : String(node.text);
  }
  return {
    role: node.role ?? "",
    name:
      typeof node.name === "string"
        ? node.name
        : node.name
          ? String(node.name)
          : "",
    attrs: node.attrs,
    children: node.children.map(toAriaNode),
  };
}

function parseActual(source: string): (AriaNode | string)[] {
  return parseTemplate(source).map(toAriaNode);
}

function nameMatches(
  actual: string,
  template: string | RegExp | undefined,
): boolean {
  if (template === undefined) return true;
  if (template instanceof RegExp) return template.test(actual);
  return actual === template;
}

function nodeMatches(
  actual: AriaNode | string,
  template: RawTemplate,
): boolean {
  if (typeof actual === "string") {
    if (template.text !== undefined) {
      return nameMatches(actual, template.text);
    }
    return false;
  }
  if (template.text !== undefined) return false;
  if (template.role !== undefined && template.role !== actual.role)
    return false;
  if (!nameMatches(actual.name, template.name)) return false;
  for (const [key, value] of Object.entries(template.attrs)) {
    const actualValue = actual.attrs[key];
    if (actualValue === undefined) return false;
    if (value !== true && String(actualValue) !== String(value)) return false;
  }
  if (template.children.length === 0) return true;
  const actualChildren = actual.children;
  if (template.children.length > actualChildren.length) return false;
  for (let i = 0; i < template.children.length; i++) {
    const templateChild = template.children[i];
    const actualChild = actualChildren[i];
    if (!templateChild || actualChild === undefined) return false;
    if (!nodeMatches(actualChild, templateChild)) return false;
  }
  return true;
}

function treesMatch(
  actual: (AriaNode | string)[],
  template: RawTemplate[],
): boolean {
  if (template.length === 0) return actual.length === 0;
  if (template.length > actual.length) return false;
  for (let i = 0; i < template.length; i++) {
    const templateNode = template[i];
    const actualNode = actual[i];
    if (!templateNode || actualNode === undefined) return false;
    if (!nodeMatches(actualNode, templateNode)) return false;
  }
  return true;
}

// Reads Playwright's YAML template, so a name may be quoted or a
// regular expression, with `[attr]` filters and nested children
// by indent.
export function matchesAriaTemplate(actual: string, template: string): boolean {
  if (template.trim() === "") return actual.trim() === "";
  try {
    const actualTree = parseActual(actual);
    const templateTree = parseTemplate(template);
    return treesMatch(actualTree, templateTree);
  } catch {
    return false;
  }
}

/**
 * Reads the page's aria snapshot. When the page
 * offers `ariaSnapshot` it is used; otherwise the
 * page engine's snapshot is evaluated.
 */
export async function readAriaSnapshot(page: A11yPage): Promise<string> {
  if (typeof page.ariaSnapshot === "function") {
    return page.ariaSnapshot();
  }
  return page.evaluate((): string => {
    // eslint-disable-next-line typescript/consistent-type-assertions -- page global
    const w = window as unknown as Record<string, unknown>;
    // eslint-disable-next-line typescript/consistent-type-assertions -- page global shape is runtime only
    const engine = w["__statius"] as
      | {
          ariaSnapshot?: (el: Element) => string;
        }
      | undefined;
    if (engine?.ariaSnapshot && document.body) {
      return engine.ariaSnapshot(document.body);
    }
    return "";
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isA11yPageLike(value: unknown): value is A11yPage {
  return (
    isRecord(value) &&
    typeof value["evaluate"] === "function" &&
    typeof value["emulateMedia"] === "function"
  );
}

function isAriaString(value: unknown): value is string {
  return typeof value === "string";
}

function kindOf(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

function reasonOf(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return reason.replace(/^plautus: /, "");
}

// axe's `target` is a selector per frame, and a shadow root's is a list
// of its own, so each part is flattened to one line.
export const selectorPart = (part: unknown): string =>
  typeof part === "string"
    ? part
    : Array.isArray(part)
      ? part.map(selectorPart).join(" ")
      : (JSON.stringify(part) ?? "");

interface AriaDifference {
  readonly expected: string | undefined;
  readonly received: string | undefined;
}

// Walked as the match walks, a template's children a prefix of the
// received node's, so the pair it shows is the one that failed, not the
// first line that reads differently: a regex name or a dropped child
// matches without being the same text.
function firstDifference(
  actual: readonly RawTemplate[],
  template: readonly RawTemplate[],
  top: boolean,
): AriaDifference | undefined {
  if (top && template.length === 0) {
    const [first] = actual;
    return first && { expected: undefined, received: first.line };
  }
  for (const [index, node] of template.entries()) {
    const got = actual[index];
    if (got === undefined) return { expected: node.line, received: undefined };
    if (!nodeMatches(toAriaNode(got), { ...node, children: [] })) {
      return { expected: node.line, received: got.line };
    }
    const inner = firstDifference(got.children, node.children, false);
    if (inner) return inner;
  }
  return undefined;
}

function ariaRows(paint: Paint, actual: string, template: string): string[] {
  let difference: AriaDifference | undefined;
  try {
    difference = firstDifference(
      parseTemplate(actual),
      parseTemplate(template),
      true,
    );
  } catch (error) {
    return [`  ${reasonOf(error)}`];
  }
  if (difference === undefined) return [];
  // The indent, the label, and the gap take 12 columns, so the line
  // gets the rest of the 80.
  const width = MEASURE - 12;
  const shown = (line: string | undefined): string =>
    line === undefined ? paint.dim("nothing") : truncateWords(line, width);
  return aligned([
    [paint.dim("expected"), shown(difference.expected)],
    [paint.dim("received"), shown(difference.received)],
  ]);
}

// A named aria baseline: the received snapshot is written as the
// template, so a person can loosen it by hand (a regex name, fewer
// children) and later runs match against that. A mismatch writes the
// received snapshot to the artifacts directory.
function matchNamedAria(
  hint: string,
  actual: string,
  name: string,
  options: BaselineOptions,
): MatcherReturnType {
  const text = actual.endsWith("\n") ? actual : `${actual}\n`;
  const received = new TextEncoder().encode(text);
  try {
    const state = settleBaseline(name, "aria", received, options);
    if (state.status !== "stored") {
      const failure = baselineFailure(state);
      return {
        pass: state.status === "written",
        name: "toMatchAriaTemplate",
        expected: state.path,
        actual,
        message: () => failureMessage(hint, failure),
      };
    }
    const template = new TextDecoder().decode(state.bytes);
    const pass = matchesAriaTemplate(actual, template);
    if (!pass) writeFileAtomic(state.artifactPath, received);
    const file = basename(state.path);
    return {
      pass,
      name: "toMatchAriaTemplate",
      expected: template,
      actual,
      message: () => {
        const paint = messagePaint();
        const failure: Failure = pass
          ? {
              mark: "pass",
              verdict: `Aria tree matches ${file}`,
              body: [`  ${shownPath(state.path)}`],
            }
          : {
              verdict: `Aria tree differs from ${file}`,
              body: ariaRows(paint, actual, template),
              footer: [`see ${shownPath(state.artifactPath)}`, ACCEPT],
            };
        return failureMessage(hint, failure, paint);
      },
    };
  } catch (error) {
    return {
      pass: false,
      name: "toMatchAriaTemplate",
      expected: name,
      actual,
      message: () =>
        failureMessage(hint, {
          verdict: `Aria baseline ${name} can't be settled`,
          body: [`  ${reasonOf(error)}`],
        }),
    };
  }
}

function ariaReadFailure(hint: string, error: unknown): string {
  return failureMessage(hint, {
    verdict: "Couldn't read the page's aria tree",
    body: [`  ${reasonOf(error)}`],
  });
}

function ariaKindFailure(hint: string, received: unknown): string {
  return failureMessage(hint, {
    verdict: `Can't read an aria tree from ${kindOf(received)}`,
    footer: "pass a page, or an aria snapshot string",
  });
}

function toMatchAriaNamed(
  hint: string,
  received: unknown,
  name: string,
  options: BaselineOptions,
): MatcherReturnType | Promise<MatcherReturnType> {
  if (isAriaString(received)) {
    return matchNamedAria(hint, received, name, options);
  }
  if (isA11yPageLike(received)) {
    return readAriaSnapshot(received).then(
      (actual) => matchNamedAria(hint, actual, name, options),
      (error: unknown): MatcherReturnType => ({
        pass: false,
        name: "toMatchAriaTemplate",
        actual: received,
        expected: name,
        message: () => ariaReadFailure(hint, error),
      }),
    );
  }
  return {
    pass: false,
    name: "toMatchAriaTemplate",
    actual: received,
    expected: name,
    message: () => ariaKindFailure(hint, received),
  };
}

function inlineAria(
  hint: string,
  actual: string,
  template: string,
): MatcherReturnType {
  const pass = matchesAriaTemplate(actual, template);
  return {
    pass,
    name: "toMatchAriaTemplate",
    expected: template,
    actual,
    message: () => {
      const paint = messagePaint();
      return failureMessage(
        hint,
        pass
          ? { mark: "pass", verdict: "Aria tree matches" }
          : {
              verdict: "Aria tree differs",
              body: ariaRows(paint, actual, template),
            },
        paint,
      );
    },
  };
}

function toMatchAriaTemplate(
  this: ExpectMatcherState,
  received: unknown,
  expected: string | NamedBaseline,
  options: BaselineOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(
    "toMatchAriaTemplate",
    "received",
    "template",
    { isNot: this.isNot },
  );
  if (isNamedBaseline(expected)) {
    return toMatchAriaNamed(hint, received, expected.name, options);
  }

  if (typeof expected !== "string") {
    return {
      pass: false,
      name: "toMatchAriaTemplate",
      actual: received,
      expected,
      message: () =>
        failureMessage(hint, {
          verdict: "An aria template is a string or { name }",
          qualifier: `got ${kindOf(expected)}`,
        }),
    };
  }

  if (isAriaString(received)) return inlineAria(hint, received, expected);

  if (isA11yPageLike(received)) {
    return readAriaSnapshot(received).then(
      (actual) => inlineAria(hint, actual, expected),
      (error: unknown): MatcherReturnType => ({
        pass: false,
        name: "toMatchAriaTemplate",
        actual: received,
        expected,
        message: () => ariaReadFailure(hint, error),
      }),
    );
  }

  return {
    pass: false,
    name: "toMatchAriaTemplate",
    actual: received,
    expected,
    message: () => ariaKindFailure(hint, received),
  };
}

// index.ts spreads these into `matchers`, so a test extends with
// one object.
export const a11yMatchers: {
  readonly toMatchAriaTemplate: typeof toMatchAriaTemplate;
} = {
  toMatchAriaTemplate,
};
