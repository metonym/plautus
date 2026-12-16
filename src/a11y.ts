// Parity a11y gates: WCAG contrast, an axe sweep, an
// aria snapshot matcher, and media emulation for reduced
// motion and extra contrast. Contrast is WCAG 2 relative
// luminance: a translucent foreground composites over
// the background, a translucent background is unknown.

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
  count,
  cssColor,
  cssName,
  type Failure,
  failureMessage,
  messagePaint,
  nameRows,
  type Paint,
  sig,
} from "./message.ts";
import {
  aligned,
  MEASURE,
  plural,
  textWidth,
  truncateWords,
} from "./terminal.ts";

/** WCAG AA for normal text. */
export const CONTRAST_RATIO_TEXT: number = 4.5;
/** WCAG AA for large text and non text. */
export const CONTRAST_RATIO_LARGE_TEXT: number = 3;
/** Alias for the large text ratio. */
export const CONTRAST_RATIO_NON_TEXT: number = 3;
/** Large text threshold for regular weight, in pixels. */
export const CONTRAST_LARGE_FONT_PX: number = 24;
/** Large text threshold for bold, in pixels. */
export const CONTRAST_LARGE_BOLD_FONT_PX: number = 18.66;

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

/** WCAG grade for a ratio. */
export function contrastGrade(
  ratio: number,
): "AAA" | "AA" | "AA large" | "fail" {
  if (ratio >= 7) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3) return "AA large";
  return "fail";
}

/** Whether a font size and weight is large text. */
export function isLargeText(fontSizePx: number, fontWeight: number): boolean {
  if (fontWeight >= 700) return fontSizePx >= CONTRAST_LARGE_BOLD_FONT_PX;
  return fontSizePx >= CONTRAST_LARGE_FONT_PX;
}

/** The ratio a font size and weight holds to. */
export function contrastThreshold(
  fontSizePx: number,
  fontWeight: number,
): number {
  return isLargeText(fontSizePx, fontWeight)
    ? CONTRAST_RATIO_LARGE_TEXT
    : CONTRAST_RATIO_TEXT;
}

/** Input for a contrast check. */
export interface ContrastInput {
  readonly fg: string;
  readonly bg: string;
  readonly fontSizePx?: number;
  readonly fontWeight?: number;
  readonly minRatio?: number;
}

/** A checked contrast pair. */
export interface ContrastReport {
  readonly fg: string;
  readonly bg: string;
  readonly ratio: number | undefined;
  readonly threshold: number;
  readonly pass: boolean;
  readonly grade: string;
  readonly fontSizePx: number;
  readonly fontWeight: number;
}

/**
 * Checks one foreground and background pair. The
 * threshold is the large text ratio when the font
 * is large and normal text otherwise.
 */
export function checkContrast(
  fg: string,
  bg: string,
  options: {
    readonly fontSizePx?: number;
    readonly fontWeight?: number;
    readonly minRatio?: number;
  } = {},
): ContrastReport {
  const fontSizePx = options.fontSizePx ?? 16;
  const fontWeight = options.fontWeight ?? 400;
  const ratio = contrastRatio(fg, bg);
  const threshold =
    options.minRatio ?? contrastThreshold(fontSizePx, fontWeight);
  const pass = ratio !== undefined && ratio >= threshold;
  const grade = ratio === undefined ? "fail" : contrastGrade(ratio);
  return { fg, bg, ratio, threshold, pass, grade, fontSizePx, fontWeight };
}

/** A text node the collector measured. */
export interface ContrastNode {
  /** The node's `data-parity` value, else its tag name. */
  readonly id: string;
  /** The node's `data-parity` value, when it has one. */
  readonly parity?: string;
  readonly text: string;
  readonly fg: string;
  readonly bg: string;
  readonly ratio: number | undefined;
  readonly threshold: number;
  readonly pass: boolean;
  readonly fontSizePx: number;
  readonly fontWeight: number;
  /** Why the ratio is unknown, such as a background image. */
  readonly reason?: string;
}

/** Media state an a11y run pins or checks. */
export interface A11yMediaState {
  readonly reducedMotion?: "reduce" | "no-preference" | null;
  readonly contrast?: "more" | "no-preference" | null;
  readonly colorScheme?: "light" | "dark" | "no-preference" | null;
  readonly forcedColors?: "active" | "none" | null;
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

/**
 * Pins reduced motion and contrast for an a11y run.
 * Pass null to clear one feature.
 */
export async function emulateA11yMedia(
  page: A11yPage,
  state: A11yMediaState,
): Promise<void> {
  await page.emulateMedia({
    reducedMotion: state.reducedMotion ?? null,
    contrast: state.contrast ?? null,
    colorScheme: state.colorScheme ?? null,
    forcedColors: state.forcedColors ?? null,
  });
}

/**
 * Reads the page's media matches after emulation.
 * The text is the feature state the page reports.
 */
export async function readA11yMedia(page: A11yPage): Promise<{
  readonly reducedMotion: "reduce" | "no-preference";
  readonly contrast: "more" | "no-preference";
  readonly colorScheme: "light" | "dark";
}> {
  const media = await page.evaluate(
    (): {
      readonly reducedMotion: "reduce" | "no-preference";
      readonly contrast: "more" | "no-preference";
      readonly colorScheme: "light" | "dark";
    } => ({
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "reduce"
        : "no-preference",
      contrast: matchMedia("(prefers-contrast: more)").matches
        ? "more"
        : "no-preference",
      colorScheme: matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light",
    }),
  );
  return media;
}

/** What one contrast sweep found. */
export interface ContrastSweep {
  readonly nodes: readonly ContrastNode[];
  readonly truncated: boolean;
}

// A page of prose fits under this, and a sweep past it fails so the
// caller narrows the selector instead of waiting on one long evaluate.
const CONTRAST_NODE_LIMIT = 500;

/**
 * Measures the visible text under `selector` (default `body`) in one
 * evaluate. Each element that directly holds non-blank text is
 * reported once, against the background a reader sees: its own and
 * its ancestors' background colors composited down to the first
 * opaque one, or the white canvas. A background image on the way
 * makes the background unknown, so the node fails with a reason.
 * `truncated` is true when more than `limit` (default 500) text
 * parents existed and the rest went unmeasured.
 */
export async function collectContrastNodes(
  page: A11yPage,
  options: { readonly selector?: string; readonly limit?: number } = {},
): Promise<ContrastSweep> {
  return page.evaluate(
    (arg: { selector: string; limit: number }): ContrastSweep => {
      type Color = [number, number, number, number];
      const root = document.querySelector(arg.selector);
      if (!root) return { nodes: [], truncated: false };
      // Any CSS color the page can paint parses here, oklch and
      // color() included, because the canvas does the conversion
      // to sRGB bytes. A fully transparent color paints nothing,
      // so it reads back as alpha 0 rather than black.
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const cache = new Map<string, Color>();
      const parse = (value: string): Color => {
        const cached = cache.get(value);
        if (cached) return cached;
        let color: Color = [0, 0, 0, 0];
        if (ctx) {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = "rgba(0, 0, 0, 0)";
          ctx.fillStyle = value;
          ctx.fillRect(0, 0, 1, 1);
          const data = ctx.getImageData(0, 0, 1, 1).data;
          let alpha = (data[3] ?? 0) / 255;
          // The bitmap rounds alpha to 1/255 steps, so the exact
          // alpha comes from the normalized fillStyle when it
          // is rgba().
          const normal = String(ctx.fillStyle);
          const exact = /^rgba\(.*,\s*([0-9.]+)\)$/.exec(normal);
          if (exact && alpha > 0) alpha = Number(exact[1]);
          color = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, alpha];
        }
        cache.set(value, color);
        return color;
      };
      const over = (top: Color, below: Color): Color => {
        const alpha = top[3];
        return [
          top[0] * alpha + below[0] * (1 - alpha),
          top[1] * alpha + below[1] * (1 - alpha),
          top[2] * alpha + below[2] * (1 - alpha),
          1,
        ];
      };
      // The same WCAG 2 luminance as contrastRatio, inlined because
      // the page has no import.
      const luminance = (color: Color): number => {
        const linear = [color[0], color[1], color[2]].map((component) => {
          const x = component / 255;
          return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        });
        const [r = 0, g = 0, b = 0] = linear;
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const hex = (color: Color): string => {
        const bytes = [color[0], color[1], color[2]]
          .map((c) => Math.round(c).toString(16).padStart(2, "0"))
          .join("");
        return `#${bytes}`;
      };
      const visible = (element: Element): boolean => {
        if (typeof element.checkVisibility === "function") {
          return element.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
          });
        }
        for (
          let node: Element | null = element;
          node;
          node = node.parentElement
        ) {
          const style = getComputedStyle(node);
          if (style.display === "none") return false;
          if (style.visibility === "hidden") return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      // Layers from the element up, stopping at the first opaque
      // one, since nothing below it shows through; with none opaque
      // the white canvas does. An ancestor's opacity also fades text
      // and background together; it is not applied, so a faded
      // subtree measures as if it were opaque.
      const background = (element: Element): Color | string => {
        const layers: Color[] = [];
        for (
          let node: Element | null = element;
          node;
          node = node.parentElement
        ) {
          const style = getComputedStyle(node);
          if (style.backgroundImage !== "none") return "background image";
          const layer = parse(style.backgroundColor);
          if (layer[3] > 0) layers.push(layer);
          if (layer[3] >= 1) break;
        }
        let base: Color = [255, 255, 255, 1];
        for (const layer of layers.reverse()) base = over(layer, base);
        return base;
      };
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const seen = new Set<Element>();
      const nodes: ContrastNode[] = [];
      let truncated = false;
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const content = (text.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!content) continue;
        const element = text.parentElement;
        if (!element || seen.has(element)) continue;
        seen.add(element);
        if (!visible(element)) continue;
        if (nodes.length >= arg.limit) {
          truncated = true;
          break;
        }
        const style = getComputedStyle(element);
        const fontSizePx = Number.parseFloat(style.fontSize);
        const weightRaw = Number.parseFloat(style.fontWeight);
        const fontWeight = Number.isNaN(weightRaw) ? 400 : weightRaw;
        const large =
          fontWeight >= 700 ? fontSizePx >= 18.66 : fontSizePx >= 24;
        const threshold = large ? 3 : 4.5;
        const parity = element.getAttribute("data-parity");
        const id = parity ?? element.tagName.toLowerCase();
        const fg = style.color;
        const bg = background(element);
        const base = {
          id,
          ...(parity === null ? {} : { parity }),
          text: content.slice(0, 60),
          fg,
          threshold,
          fontSizePx,
          fontWeight,
        };
        if (typeof bg === "string") {
          nodes.push({
            ...base,
            bg: "unknown",
            ratio: undefined,
            pass: false,
            reason: bg,
          });
          continue;
        }
        const ink = over(parse(fg), bg);
        const [high, low] = [luminance(ink), luminance(bg)].sort(
          (a, b) => b - a,
        );
        const ratio = ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
        nodes.push({
          ...base,
          bg: hex(bg),
          ratio,
          pass: ratio >= threshold,
        });
      }
      return { nodes, truncated };
    },
    {
      selector: options.selector ?? "body",
      limit: options.limit ?? CONTRAST_NODE_LIMIT,
    },
  );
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
export interface AxeReport {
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

/**
 * Runs axe-core on the page through statius's `AxeBuilder`, which
 * loads axe-core from the project, and reports the violations with
 * the measured time. `include`, `exclude`, and `disableRules` scope
 * it as `AxeBuilder`'s methods of those names do. Without axe-core
 * installed it throws, unless `allowMissing` is set, so a gate that
 * can't run never passes.
 */
export async function runAxeSweep(
  page: A11yPage,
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

/**
 * Whether an actual aria snapshot matches a template.
 * The template is Playwright's YAML: a quoted name
 * or a regular expression, plus `[attr]` filters
 * and nested children by indent.
 */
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

function isContrastInput(
  value: unknown,
): value is ContrastInput & { fg: string; bg: string } {
  return (
    isRecord(value) &&
    typeof value["fg"] === "string" &&
    typeof value["bg"] === "string"
  );
}

// The matcher reads one shape, since `runAxeSweep`'s report and the
// results `AxeBuilder.analyze()` returns differ: those carry no `pass`
// and no timing.
interface AxeSwept {
  readonly violations: readonly AxeViolation[];
  readonly passes: readonly AxeViolation[];
  readonly measuredMs: number | undefined;
  readonly pass: boolean;
  readonly missing: boolean;
}

function isAxeResults(
  value: unknown,
): value is { readonly violations: readonly AxeViolation[] } {
  return isRecord(value) && Array.isArray(value["violations"]);
}

// Raw results pass on no violations, since they have no `pass`; a
// report's own `pass: false` still fails.
function toAxeSwept(results: {
  readonly violations: readonly AxeViolation[];
}): AxeSwept {
  const passes: unknown = Reflect.get(results, "passes");
  const measured: unknown = Reflect.get(results, "measuredMs");
  return {
    violations: results.violations,
    passes: Array.isArray(passes) ? passes : [],
    measuredMs: typeof measured === "number" ? measured : undefined,
    pass:
      results.violations.length === 0 && Reflect.get(results, "pass") !== false,
    missing: Reflect.get(results, "missing") === true,
  };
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

// A body row whose last cell is cut to the measure before it's painted,
// since a cut through an escape code would leave the color on.
interface Row {
  readonly cells: readonly string[];
  readonly tail: string;
  readonly paint?: (text: string) => string;
}

// A row past the measure loses just its overflow from its last cell, at
// a word, so the columns before it keep their width.
function fitRows(
  rows: readonly Row[],
  right: readonly number[] = [],
): string[] {
  const plain = aligned(
    rows.map((row) => [...row.cells, row.tail]),
    right,
  );
  return aligned(
    rows.map((row, index) => {
      const over = textWidth(plain[index] ?? "") - MEASURE;
      const tail =
        over > 0
          ? truncateWords(row.tail, Math.max(1, [...row.tail].length - over))
          : row.tail;
      return [...row.cells, row.paint ? row.paint(tail) : tail];
    }),
    right,
  );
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

const ratioText = (ratio: number): string => `${sig(ratio)}:1`;

// The last dim footer line of every result message, so a reader learns
// which principle failed and where it is written down.
const AXE_PRINCIPLE = "Accessible to everyone (WCAG 2, through axe-core)";
const TEXT_PRINCIPLE = "Text contrast (WCAG 1.4.3)";
const NON_TEXT_PRINCIPLE = "Non-text contrast (WCAG 1.4.11)";
const CONTRAST_PRINCIPLE = "Contrast (WCAG 1.4.3 text, 1.4.11 non-text)";

const textNodes = (n: number): string =>
  `${count(n)} text ${n === 1 ? "node" : "nodes"}`;

// Past this many rows the rest are counted, not listed, so a page of
// failures stays one screen.
const PAGE_FAILURES_SHOWN = 10;

// A name past this is cut, so the ratio and colors after it stay inside
// 80 columns.
const NAME_WIDTH = 28;

// Its `data-parity` name when it has one; otherwise its own text, since
// a tag name like `p` doesn't say which paragraph failed.
function nodeName(node: ContrastNode): string {
  if (node.parity !== undefined) return truncateWords(node.parity, NAME_WIDTH);
  return JSON.stringify(truncateWords(node.text, NAME_WIDTH - 2));
}

const unknownReason = (reason: string | undefined): string =>
  reason === "background image"
    ? "text over a background image"
    : (reason ?? "unmeasured");

function contrastRows(
  paint: Paint,
  failing: readonly ContrastNode[],
): string[] {
  const rows = failing.slice(0, PAGE_FAILURES_SHOWN).map((node): Row =>
    node.ratio === undefined
      ? {
          cells: [paint.bold(nodeName(node)), paint.warn("unknown"), ""],
          tail: unknownReason(node.reason),
          paint: paint.dim,
        }
      : {
          cells: [
            paint.bold(nodeName(node)),
            paint.bad(ratioText(node.ratio)),
            paint.dim(`of ${sig(node.threshold)}`),
          ],
          tail: `${cssColor(node.fg)} on ${cssColor(node.bg)}`,
        },
  );
  const lines = fitRows(rows, [1]);
  const rest = failing.length - PAGE_FAILURES_SHOWN;
  if (rest > 0) lines.push(`  ${paint.dim(`and ${count(rest)} more`)}`);
  return lines;
}

function pageContrastFailure(
  paint: Paint,
  nodes: readonly ContrastNode[],
  failing: readonly ContrastNode[],
  truncated: boolean,
  selector: string,
): Failure {
  if (truncated) {
    const below =
      failing.length > 0
        ? ` · ${count(failing.length)} below their contrast`
        : "";
    return {
      verdict: `Sweep stopped after ${textNodes(nodes.length)}`,
      qualifier: `under ${selector}${below}`,
      body: contrastRows(paint, failing),
      footer: "raise limit, or narrow the selector, so every node is measured",
    };
  }
  if (nodes.length === 0) {
    return {
      verdict: `No visible text under ${selector}`,
      footer: "check the selector, or wait for the page to render",
    };
  }
  if (failing.length > 0) {
    return {
      verdict: `${count(failing.length)} of ${count(nodes.length)} text nodes below their contrast`,
      qualifier: `under ${selector}`,
      body: contrastRows(paint, failing),
      footer: TEXT_PRINCIPLE,
    };
  }
  return {
    mark: "pass",
    verdict: "Contrast passes",
    qualifier: `${textNodes(nodes.length)} under ${selector}`,
    footer: TEXT_PRINCIPLE,
  };
}

function sizeText(report: ContrastReport): string {
  const weight =
    report.fontWeight === 400 ? "" : ` weight ${sig(report.fontWeight)}`;
  return `${sig(report.fontSizePx)} px${weight} text`;
}

function pairFailure(paint: Paint, report: ContrastReport): Failure {
  const pair = `${cssColor(report.fg)} on ${cssColor(report.bg)}`;
  if (report.ratio === undefined) {
    const parsed =
      rgba(report.fg) !== undefined && rgba(report.bg) !== undefined;
    return {
      verdict: `${pair} has no ratio`,
      qualifier: parsed
        ? "the background is translucent"
        : "a color didn't parse",
    };
  }
  const ratio = ratioText(report.ratio);
  return {
    mark: report.pass ? "pass" : "fail",
    verdict: `${pair} is ${report.pass ? ratio : paint.bad(ratio)}`,
    qualifier: `${sizeText(report)} needs ${ratioText(report.threshold)}`,
    footer: TEXT_PRINCIPLE,
  };
}

function isContrastLocator(value: unknown): value is ContrastLocator {
  return (
    isRecord(value) &&
    typeof value["evaluate"] === "function" &&
    typeof value["evaluateAll"] === "function" &&
    typeof value["goto"] !== "function"
  );
}

// Named by its selector, `locator('svg path')`, since a reader finds the
// element by it; a locator that can't print one is "the element".
function locatorName(locator: ContrastLocator): string {
  const print: unknown = Reflect.get(locator, "toString");
  if (typeof print !== "function" || print === Object.prototype.toString)
    return "the element";
  const name: unknown = Reflect.apply(print, locator, []);
  return typeof name === "string" ? name : "the element";
}

// Shown as the hex it rounds to, since a composited color has fractional
// channels and a reader searches their stylesheet for hex.
function shownColor(value: string): string {
  const color = rgba(value);
  if (color === undefined || color[3] < 255) return value;
  const hex = [color[0], color[1], color[2]]
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("");
  return `#${hex}`;
}

function locatorContrast(
  hint: string,
  locator: ContrastLocator,
  expected: unknown,
): Promise<MatcherReturnType> {
  const options: ContrastOfOptions & { readonly minRatio?: number } = isRecord(
    expected,
  )
    ? expected
    : {};
  const property = options.property ?? "color";
  const target = `${options.pseudo ?? ""}${options.pseudo ? " " : ""}${property}`;
  const principle = property === "color" ? TEXT_PRINCIPLE : NON_TEXT_PRINCIPLE;
  return readContrastOf(locator, options).then(
    (reading): MatcherReturnType => {
      const ratio =
        reading.reason === undefined
          ? contrastRatio(reading.fg, reading.bg)
          : undefined;
      const needs =
        typeof expected === "number"
          ? expected
          : (options.minRatio ??
            (property === "color"
              ? contrastThreshold(reading.fontSizePx, reading.fontWeight)
              : CONTRAST_RATIO_NON_TEXT));
      const pass = ratio !== undefined && ratio >= needs;
      const name = locatorName(locator);
      const kind =
        property === "color"
          ? `${sig(reading.fontSizePx)} px text`
          : "non-text";
      return {
        pass,
        name: "toHaveContrast",
        expected: needs,
        actual: ratio,
        message: () => {
          const paint = messagePaint();
          const failure: Failure =
            ratio === undefined
              ? {
                  verdict: `${target} of ${name} has no ratio`,
                  qualifier: reading.reason ?? "a color didn't parse",
                  footer: principle,
                }
              : {
                  mark: pass ? "pass" : "fail",
                  verdict: `${target} of ${name} is ${pass ? ratioText(ratio) : paint.bad(ratioText(ratio))}`,
                  qualifier: `${kind} needs ${ratioText(needs)}`,
                  body: [
                    `  ${shownColor(reading.fg)} on ${shownColor(reading.bg)}, as composited`,
                  ],
                  footer: principle,
                };
          return failureMessage(hint, failure, paint);
        },
      };
    },
    (error: unknown): MatcherReturnType => ({
      pass: false,
      name: "toHaveContrast",
      actual: locator,
      expected,
      message: () =>
        failureMessage(hint, {
          verdict: `Couldn't read the ${target} of ${locatorName(locator)}`,
          body: [`  ${reasonOf(error)}`],
        }),
    }),
  );
}

function toHaveContrast(
  this: ExpectMatcherState,
  received: unknown,
  expected?:
    | number
    | ContrastInput
    | {
        readonly minRatio?: number;
        readonly selector?: string;
        readonly limit?: number;
      }
    | (ContrastOfOptions & { readonly minRatio?: number }),
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(
    "toHaveContrast",
    "received",
    "expected",
    {
      isNot: this.isNot,
    },
  );
  const hintName = this.utils.matcherHint(
    "toHaveContrast",
    "received",
    "minRatio",
    {
      isNot: this.isNot,
    },
  );
  const pairMessage = (report: ContrastReport) => (): string => {
    const paint = messagePaint();
    return failureMessage(hint, pairFailure(paint, report), paint);
  };

  // The received pair itself holds the numbers.
  if (isContrastInput(received)) {
    const contrastOptions: {
      fontSizePx?: number;
      fontWeight?: number;
      minRatio?: number;
    } = {};
    if (received.fontSizePx !== undefined)
      contrastOptions.fontSizePx = received.fontSizePx;
    if (received.fontWeight !== undefined)
      contrastOptions.fontWeight = received.fontWeight;
    if (typeof expected === "number") contrastOptions.minRatio = expected;
    else if (received.minRatio !== undefined)
      contrastOptions.minRatio = received.minRatio;
    const report = checkContrast(received.fg, received.bg, contrastOptions);
    return {
      pass: report.pass,
      name: "toHaveContrast",
      expected: report.threshold,
      actual: report.ratio,
      message: pairMessage(report),
    };
  }

  // The received is a locator: measure its color over its backdrop.
  if (isContrastLocator(received)) {
    return locatorContrast(hint, received, expected);
  }

  // The received is a page: measure the text it renders.
  if (isRecord(received) && typeof received["evaluate"] === "function") {
    // eslint-disable-next-line typescript/consistent-type-assertions -- page duck type
    const page = received as unknown as A11yPage;
    if (isContrastInput(expected)) {
      return {
        pass: false,
        name: "toHaveContrast",
        actual: received,
        expected,
        message: () =>
          failureMessage(hint, {
            verdict: "A page measures its own colors",
            qualifier: "it takes { minRatio, selector, limit }",
            footer:
              "to check a { fg, bg } pair, call toHaveContrast on the pair itself",
          }),
      };
    }
    const options = isRecord(expected) ? expected : {};
    const minRatio = typeof expected === "number" ? expected : options.minRatio;
    const selector = options.selector ?? "body";
    const collect: { selector: string; limit?: number } = { selector };
    if (options.limit !== undefined) collect.limit = options.limit;
    return collectContrastNodes(page, collect).then(
      (sweep): MatcherReturnType => {
        const nodes = sweep.nodes.map((node): ContrastNode => {
          if (minRatio === undefined) return node;
          const pass = node.ratio !== undefined && node.ratio >= minRatio;
          return { ...node, threshold: minRatio, pass };
        });
        const failing = nodes.filter((node) => !node.pass);
        const pass =
          nodes.length > 0 && failing.length === 0 && !sweep.truncated;
        return {
          pass,
          name: "toHaveContrast",
          expected: minRatio ?? "WCAG AA",
          actual: nodes,
          message: () => {
            const paint = messagePaint();
            const failure = pageContrastFailure(
              paint,
              nodes,
              failing,
              sweep.truncated,
              selector,
            );
            return failureMessage(hint, failure, paint);
          },
        };
      },
      (error: unknown): MatcherReturnType => ({
        pass: false,
        name: "toHaveContrast",
        actual: received,
        expected,
        message: () =>
          failureMessage(hintName, {
            verdict: `Couldn't measure contrast under ${selector}`,
            body: [`  ${reasonOf(error)}`],
          }),
      }),
    );
  }

  // The received is a ratio number.
  if (typeof received === "number") {
    const threshold =
      typeof expected === "number" ? expected : CONTRAST_RATIO_TEXT;
    const pass = received >= threshold;
    return {
      pass,
      name: "toHaveContrast",
      expected: threshold,
      actual: received,
      message: () => {
        const paint = messagePaint();
        const ratio = ratioText(received);
        const needs = ratioText(threshold);
        return failureMessage(
          hint,
          pass
            ? {
                mark: "pass",
                verdict: `${ratio} meets ${needs}`,
                footer: CONTRAST_PRINCIPLE,
              }
            : {
                verdict: `${paint.bad(ratio)} is below ${needs}`,
                footer: CONTRAST_PRINCIPLE,
              },
          paint,
        );
      },
    };
  }

  // The received is two color strings joined by " on ".
  if (typeof received === "string" && received.includes(" on ")) {
    const [fg = "", bg = ""] = received.split(" on ");
    const stringOptions: { minRatio?: number } = {};
    if (typeof expected === "number") stringOptions.minRatio = expected;
    const report = checkContrast(fg.trim(), bg.trim(), stringOptions);
    return {
      pass: report.pass,
      name: "toHaveContrast",
      expected: report.threshold,
      actual: report.ratio,
      message: pairMessage(report),
    };
  }

  return {
    pass: false,
    name: "toHaveContrast",
    actual: received,
    expected,
    message: () =>
      failureMessage(hint, {
        verdict: `Can't measure contrast on ${kindOf(received)}`,
        footer:
          'pass a page, a { fg, bg, fontSizePx? } pair, a ratio, or "fg on bg"',
      }),
  };
}

function impactWord(paint: Paint, impact: string | null | undefined): string {
  if (impact === "critical" || impact === "serious") return paint.bad(impact);
  if (impact === "moderate") return paint.warn(impact);
  return impact ?? "";
}

// axe's `target` is a selector per frame, and a shadow root's is a list
// of its own, so each part is flattened to one line.
const selectorPart = (part: unknown): string =>
  typeof part === "string"
    ? part
    : Array.isArray(part)
      ? part.map(selectorPart).join(" ")
      : (JSON.stringify(part) ?? "");

// The help links differ only in the rule's id, so the footer names the
// address once, as `<rule>`, rather than a link a row; a report whose
// links don't share one lists each.
function rulesFooter(violations: readonly AxeViolation[]): string[] {
  const links = violations.flatMap((violation) =>
    violation.helpUrl
      ? [
          {
            id: violation.id,
            url: violation.helpUrl
              .replace(/^https?:\/\//, "")
              .replace(/[?#].*$/, ""),
          },
        ]
      : [],
  );
  const [first] = links;
  if (first === undefined) return [];
  const base = first.url.endsWith(`/${first.id}`)
    ? first.url.slice(0, -first.id.length)
    : undefined;
  if (
    links.length > 1 &&
    base !== undefined &&
    links.every((link) => link.url === `${base}${link.id}`)
  ) {
    return [`rules at ${base}<rule>`];
  }
  return links.slice(0, PAGE_FAILURES_SHOWN).map((link) => `see ${link.url}`);
}

function axeFailure(paint: Paint, report: AxeSwept): Failure {
  const measured =
    report.measuredMs === undefined
      ? undefined
      : `measured in ${sig(report.measuredMs)} ms`;
  if (report.missing) {
    return {
      mark: "pass",
      verdict: "No axe sweep ran",
      qualifier: "axe-core isn't installed, and allowMissing passed it",
    };
  }
  const rules = `${plural(report.passes.length, "rule")} passed`;
  const passed = measured === undefined ? rules : `${rules} · ${measured}`;
  const { violations } = report;
  if (violations.length === 0) {
    return report.pass
      ? {
          mark: "pass",
          verdict: "No axe rules failed",
          qualifier: passed,
          footer: AXE_PRINCIPLE,
        }
      : {
          verdict: "The axe report failed with no violations",
          ...(measured === undefined ? {} : { qualifier: measured }),
          footer: AXE_PRINCIPLE,
        };
  }
  const nodes = violations.reduce((sum, v) => sum + v.nodes.length, 0);
  const rows = violations
    .slice(0, PAGE_FAILURES_SHOWN)
    .map((violation): Row => ({
      cells: [
        paint.bold(violation.id),
        impactWord(paint, violation.impact),
        plural(violation.nodes.length, "node"),
      ],
      tail: violation.nodes
        .map((node) => node.target.map(selectorPart).join(" "))
        .join(", "),
      paint: paint.dim,
    }));
  const body = fitRows(rows);
  const rest = violations.length - PAGE_FAILURES_SHOWN;
  if (rest > 0) body.push(`  ${paint.dim(`and ${count(rest)} more`)}`);
  return {
    verdict: `${plural(violations.length, "axe rule")} failed on ${plural(nodes, "node")}`,
    qualifier: passed,
    body,
    footer: [...rulesFooter(violations), AXE_PRINCIPLE],
  };
}

function toHaveNoAxeViolations(
  this: ExpectMatcherState,
  received: unknown,
  options: AxeSweepOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(
    "toHaveNoAxeViolations",
    "received",
    "options",
    { isNot: this.isNot },
  );

  const describe = (report: AxeSwept) => (): string => {
    const paint = messagePaint();
    return failureMessage(hint, axeFailure(paint, report), paint);
  };

  if (isAxeResults(received)) {
    const report = toAxeSwept(received);
    return {
      pass: report.pass,
      name: "toHaveNoAxeViolations",
      expected: 0,
      actual: report.violations.length,
      message: describe(report),
    };
  }

  if (isA11yPageLike(received)) {
    return runAxeSweep(received, options).then(
      (report): MatcherReturnType => ({
        pass: report.pass,
        name: "toHaveNoAxeViolations",
        expected: 0,
        actual: report.violations.length,
        message: describe(toAxeSwept(report)),
      }),
      (error: unknown): MatcherReturnType => ({
        pass: false,
        name: "toHaveNoAxeViolations",
        actual: received,
        expected: options,
        message: () =>
          failureMessage(
            hint,
            isAxeMissing(error)
              ? {
                  verdict: "The axe sweep needs axe-core",
                  footer: "bun add -d axe-core, or pass { allowMissing: true }",
                }
              : {
                  verdict: "The axe sweep failed",
                  body: [`  ${reasonOf(error)}`],
                },
          ),
      }),
    );
  }

  return {
    pass: false,
    name: "toHaveNoAxeViolations",
    actual: received,
    expected: options,
    message: () =>
      failureMessage(hint, {
        verdict: `Can't sweep ${kindOf(received)} for axe violations`,
        footer:
          "pass a page, the report runAxeSweep returns, or AxeBuilder's results",
      }),
  };
}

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

const MEDIA_FEATURES = ["reducedMotion", "contrast", "colorScheme"] as const;

function toHaveA11yMedia(
  this: ExpectMatcherState,
  received: unknown,
  expected: A11yMediaState,
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(
    "toHaveA11yMedia",
    "received",
    "expected",
    {
      isNot: this.isNot,
    },
  );

  if (!isA11yPageLike(received)) {
    return {
      pass: false,
      name: "toHaveA11yMedia",
      actual: received,
      expected,
      message: () =>
        failureMessage(hint, {
          verdict: `Can't emulate media on ${kindOf(received)}`,
          footer: "pass a page",
        }),
    };
  }

  return emulateA11yMedia(received, expected)
    .then(() => readA11yMedia(received))
    .then((actual): MatcherReturnType => {
      // A color scheme of no preference is skipped, since the page reads
      // back light or dark, never that.
      const checked = MEDIA_FEATURES.filter((feature) => {
        const want = expected[feature];
        return (
          want != null &&
          !(feature === "colorScheme" && want === "no-preference")
        );
      });
      const differ = checked.filter(
        (feature) => expected[feature] !== actual[feature],
      );
      const pass = differ.length === 0;
      return {
        pass,
        name: "toHaveA11yMedia",
        expected,
        actual,
        message: () => {
          const paint = messagePaint();
          const failure: Failure = pass
            ? {
                mark: "pass",
                verdict: "Media features match",
                body: nameRows(
                  paint,
                  checked.map((feature) => [cssName(feature), actual[feature]]),
                ),
              }
            : {
                verdict: "Media features differ",
                body: nameRows(
                  paint,
                  differ.map((feature) => [
                    cssName(feature),
                    `${actual[feature]} → ${String(expected[feature])}`,
                  ]),
                ),
                footer:
                  "the page reports these after emulateMedia; the browser may not emulate them",
              };
          return failureMessage(hint, failure, paint);
        },
      };
    })
    .catch((error: unknown): MatcherReturnType => ({
      pass: false,
      name: "toHaveA11yMedia",
      actual: received,
      expected,
      message: () =>
        failureMessage(hint, {
          verdict: "Couldn't emulate media features",
          body: [`  ${reasonOf(error)}`],
        }),
    }));
}

// index.ts spreads these into `matchers`, so a test extends with one
// object.
// The a11y matchers for `expect.extend`. Extend
// `statius`'s `expect` with them to get
// `toHaveContrast`, `toHaveNoAxeViolations`,
// `toMatchAriaTemplate`, and `toHaveA11yMedia`.
export const a11yMatchers: {
  readonly toHaveContrast: typeof toHaveContrast;
  readonly toHaveNoAxeViolations: typeof toHaveNoAxeViolations;
  readonly toMatchAriaTemplate: typeof toMatchAriaTemplate;
  readonly toHaveA11yMedia: typeof toHaveA11yMedia;
} = {
  toHaveContrast,
  toHaveNoAxeViolations,
  toMatchAriaTemplate,
  toHaveA11yMedia,
};
