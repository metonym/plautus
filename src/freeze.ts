// Deterministic freeze for parity runs: one page that cannot drift
// between runs. The clock is installed at a fixed instant, so `Date`,
// `performance.now`, and timers read the same on every run;
// `Math.random` is seeded; the caret is hidden; animations are finished
// or paused before a readback; media and the viewport are pinned; and
// the network reaches the page's own origin alone, so a third party
// can't change what the page shows. Fonts load from the page as they
// are, or from local files the caller maps. `readLens` reads what the
// page drew on its canvas and never draws on it.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { SettlePage } from "./settle.ts";
import { settlePage } from "./settle.ts";

/** Viewport a frozen run pins for every lens row. */
export const FREEZE_VIEWPORT: Readonly<{ width: number; height: number }> = {
  width: 1280,
  height: 720,
};

/** The instant the frozen clock reads: 2025-01-01T00:00:00Z. */
export const FREEZE_TIME = 1_735_689_600_000;

/** The default seed for the page's `Math.random`. */
export const FREEZE_SEED = 1;

const FONT_CONTENT_TYPES: Readonly<Record<string, string>> = {
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
};

const CARET_CSS =
  "*, *::before, *::after { caret-color: transparent !important; }";

/** The slice of a page `freezePage` needs. */
export interface FreezePage extends SettlePage {
  route(
    url: string | RegExp,
    handler: (route: FreezeRoute) => Promise<void> | void,
  ): Promise<void>;
  emulateMedia(options: {
    readonly media?: "screen" | "print" | null;
    readonly colorScheme?: "light" | "dark" | "no-preference" | null;
    readonly reducedMotion?: "reduce" | "no-preference" | null;
    readonly forcedColors?: "active" | "none" | null;
    readonly contrast?: "more" | "no-preference" | null;
  }): Promise<void>;
  addInitScript(
    script: string | ((arg: unknown) => unknown),
    arg?: unknown,
  ): Promise<void>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  readonly clock: {
    install(options?: {
      readonly time?: number | string | Date;
    }): Promise<void>;
  };
}

/** The slice of a route `freezePage` answers. */
export interface FreezeRoute {
  request(): { readonly url: () => string };
  fulfill(options: {
    readonly status?: number;
    readonly contentType?: string;
    readonly body?: string | Uint8Array;
    readonly headers?: Readonly<Record<string, string>>;
  }): Promise<void>;
  abort(): Promise<void>;
  continue(): Promise<void>;
}

/** A lens readback: the bytes the page drew and their hash. */
export interface LensReadback {
  readonly width: number;
  readonly height: number;
  /** The canvas PNG as a data URL. */
  readonly dataUrl: string;
  /** The PNG bytes behind the data URL. */
  readonly bytes: Uint8Array;
  /** SHA-256 hex of the bytes, stable across frozen runs. */
  readonly hash: string;
  /** WebGL renderer string, deterministic on SwiftShader. */
  readonly renderer: string;
  /** The raw RGBA of the canvas, for pixel checks. */
  readonly rgba: Uint8Array;
}

/** A pinned route stub `freezePage` fulfills. */
export interface FreezeStub {
  readonly body: string | Uint8Array;
  readonly contentType?: string;
  readonly status?: number;
}

/** A font request served from a local file. */
export interface FreezeFont {
  /** The request URL: a glob, as `page.route` takes, or a RegExp. */
  readonly url: string | RegExp;
  /** The file whose bytes answer it; the extension sets the type. */
  readonly path: string;
}

/** Options for `freezePage`. */
export interface FreezeOptions {
  /** Color scheme to emulate. Default `"light"`. */
  readonly theme?: "light" | "dark";
  /** The instant the clock is installed at. Default `FREEZE_TIME`. */
  readonly time?: number | string | Date;
  /** Seed for the page's `Math.random`. Default `FREEZE_SEED`. */
  readonly seed?: number;
  /** Font requests answered from local files, matched first. */
  readonly fonts?: readonly FreezeFont[];
  /**
   * The page's origin. Default: the origin of the first request,
   * which is the document the first `goto` opens.
   */
  readonly baseURL?: string;
  /** More origins whose requests go through. */
  readonly allow?: readonly string[];
  /**
   * What a request to any other origin gets: `"abort"` fails it,
   * `"empty"` answers 204 with no body. Default `"abort"`.
   */
  readonly external?: "abort" | "empty";
  /** Extra route stubs, matched before the rest. */
  readonly routes?: Readonly<Record<string, FreezeStub>>;
}

/** Options for `readLens`. */
export interface LensOptions {
  /** Finish animations and settle before reading. Default true. */
  readonly settle?: boolean;
  /** The canvas to read. Default `"#lens"`. */
  readonly selector?: string;
}

interface FreezeScriptArg {
  readonly seed: number;
  readonly caret: string;
}

/**
 * Hashes bytes with SHA-256 hex. The hash is the proof a readback
 * repeated: `readLens` hashes its PNG bytes this way, so three frozen
 * runs print the same hex string.
 */
export function hashBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Pins media so a frozen run sees the same scheme and motion on every
 * launch: the theme (light unless asked), reduced motion, no forced
 * colors, no extra contrast. sRGB color itself is the launch flag.
 */
export async function freezeMedia(
  page: FreezePage,
  options: Pick<FreezeOptions, "theme"> = {},
): Promise<void> {
  await page.emulateMedia({
    colorScheme: options.theme ?? "light",
    reducedMotion: "reduce",
    forcedColors: "none",
    contrast: "no-preference",
  });
}

/**
 * Pins the viewport so every lens row lays out on the same box. The
 * context holds the scale factor, this holds the box.
 */
export async function freezeViewport(page: FreezePage): Promise<void> {
  await page.setViewportSize({
    width: FREEZE_VIEWPORT.width,
    height: FREEZE_VIEWPORT.height,
  });
}

function fontContentType(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return FONT_CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/**
 * Answers each mapped font request with the bytes of its local file,
 * read once here, so a font never depends on a CDN or on what is
 * newest that day. Fonts nobody mapped load as the page asks.
 */
export async function freezeFonts(
  page: FreezePage,
  fonts: readonly FreezeFont[] = [],
): Promise<void> {
  for (const font of fonts) {
    const body = new Uint8Array(await readFile(font.path));
    const contentType = fontContentType(font.path);
    await page.route(font.url, async (route: FreezeRoute) => {
      await route.fulfill({
        status: 200,
        contentType,
        body,
        // A font from another origin loads only with CORS.
        headers: { "access-control-allow-origin": "*" },
      });
    });
  }
}

function originOf(url: string): string | null {
  const origin = URL.parse(url)?.origin;
  return origin === undefined || origin === "null" ? null : origin;
}

/**
 * Lets the page reach its own origin and the `allow` list alone:
 * every other origin is aborted, or answered 204 empty with
 * `external: "empty"`. Mapped fonts and `routes` stubs are added after
 * the allowlist, so they answer first, as statius matches the last
 * route first.
 */
export async function freezeNetwork(
  page: FreezePage,
  options: FreezeOptions = {},
): Promise<void> {
  const allowed = new Set<string>();
  for (const entry of options.allow ?? []) {
    const origin = originOf(entry);
    if (origin === null) {
      throw new Error(`plautus: allow needs an origin, got ${entry}`);
    }
    allowed.add(origin);
  }
  let pageOrigin =
    options.baseURL === undefined ? null : originOf(options.baseURL);
  const external = options.external ?? "abort";
  await page.route("**/*", async (route: FreezeRoute) => {
    const origin = originOf(route.request().url());
    // data:, blob:, and file: requests carry no network origin.
    if (origin === null) {
      await route.continue();
      return;
    }
    pageOrigin ??= origin;
    if (origin === pageOrigin || allowed.has(origin)) {
      await route.continue();
    } else if (external === "empty") {
      await route.fulfill({ status: 204, body: "" });
    } else {
      await route.abort();
    }
  });
  await freezeFonts(page, options.fonts);
  for (const [pattern, stub] of Object.entries(options.routes ?? {})) {
    await page.route(pattern, async (route: FreezeRoute) => {
      await route.fulfill({
        status: stub.status ?? 200,
        contentType: stub.contentType ?? "application/octet-stream",
        body: stub.body,
      });
    });
  }
}

// Page side, before the clock: keeps the real timers for settlePage,
// seeds Math.random with mulberry32, and hides the caret. It reads
// every global through globalThis, so a test can run it on a stand-in.
function freezeInPage(arg: FreezeScriptArg): void {
  if (Reflect.get(globalThis, "__plautusTimers") === undefined) {
    Reflect.set(globalThis, "__plautusTimers", {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      requestAnimationFrame:
        typeof globalThis.requestAnimationFrame === "function"
          ? globalThis.requestAnimationFrame.bind(globalThis)
          : undefined,
    });
  }
  const imul = globalThis.Math.imul;
  let state = arg.seed >>> 0;
  globalThis.Math.random = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = imul(state ^ (state >>> 15), 1 | state);
    t = (t + imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const doc: Document | undefined = Reflect.get(globalThis, "document");
  if (doc === undefined) return;
  const sheet = new globalThis.CSSStyleSheet();
  sheet.replaceSync(arg.caret);
  doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
}

// Page side, after the clock: the clock starts performance.now at the
// real time of its install, which differs per run, so this counts from
// the install instead. Frame callbacks read it too.
function pinPerformanceInPage(): void {
  if (Reflect.get(globalThis, "__plautusPerformance") === true) return;
  Reflect.set(globalThis, "__plautusPerformance", true);
  const clocked = globalThis.performance.now.bind(globalThis.performance);
  const start = clocked();
  globalThis.performance.now = (): number => clocked() - start;
}

function pageScript<A>(fn: (arg: A) => void, arg: A): string {
  return `(${fn.toString()})(${JSON.stringify(arg) ?? "undefined"});`;
}

/**
 * Seeds `Math.random` (mulberry32, `seed` default `FREEZE_SEED`),
 * hides the caret on every element, and keeps the real timers for
 * `settlePage`, in every document from now on and in the current one.
 * `freezePage` calls it before it installs the clock.
 */
export async function freezeInitScript(
  page: FreezePage,
  options: Pick<FreezeOptions, "seed"> = {},
): Promise<void> {
  const source = pageScript(freezeInPage, {
    seed: options.seed ?? FREEZE_SEED,
    caret: CARET_CSS,
  });
  await page.addInitScript(source);
  await page.evaluate(source);
}

/**
 * Installs statius's clock at `time` (default `FREEZE_TIME`): `Date`,
 * `performance.now`, timers, and frames then move only when the test
 * runs the clock with `page.clock.runFor(ms)`.
 */
export async function freezeClock(
  page: FreezePage,
  options: Pick<FreezeOptions, "time"> = {},
): Promise<void> {
  await page.clock.install({ time: options.time ?? FREEZE_TIME });
  const source = pageScript(pinPerformanceInPage, undefined);
  await page.addInitScript(source);
  await page.evaluate(source);
}

/**
 * Installs the whole freeze before the first goto: media and theme,
 * viewport, seeded random and hidden caret, the clock, and the
 * network allowlist with any mapped fonts. Call it before navigating
 * so the first document already meets all of it.
 */
export async function freezePage(
  page: FreezePage,
  options: FreezeOptions = {},
): Promise<void> {
  await freezeMedia(page, options);
  await freezeViewport(page);
  // Before the clock, so it keeps the real timers.
  await freezeInitScript(page, options);
  await freezeClock(page, options);
  await freezeNetwork(page, options);
}

// Page side. An infinite animation has no end to jump to, so it stops
// at its start instead: either way the shot meets one fixed frame.
function finishInPage(): number {
  const animations = document.getAnimations();
  for (const animation of animations) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) {
      try {
        animation.finish();
        continue;
      } catch {
        // A zero playback rate can't finish; it stops below.
      }
    }
    // Pause first: a pending pause sets its hold time when it lands,
    // which would undo a time set before it.
    animation.pause();
    animation.currentTime = 0;
  }
  return animations.length;
}

/**
 * Finishes every finite CSS and Web animation and pauses every
 * infinite one at time 0, so a shot sees each at the same point on
 * every run. Returns how many animations it touched.
 */
export async function finishAnimations(page: SettlePage): Promise<number> {
  return page.evaluate(finishInPage);
}

/**
 * Reads back the canvas the page drew (`#lens` unless `selector` says
 * otherwise) as PNG bytes, raw RGBA, and the hash that repeats when
 * the freeze holds. It never draws on the canvas, so the hash is the
 * page's own drawing; it finishes animations and settles first.
 */
export async function readLens(
  page: SettlePage,
  options: LensOptions = {},
): Promise<LensReadback> {
  if (options.settle !== false) {
    await finishAnimations(page);
    await settlePage(page);
  }
  const result = await page.evaluate(
    (
      selector: string,
    ): {
      dataUrl: string;
      renderer: string;
      width: number;
      height: number;
      rgbaBase64: string;
    } => {
      const canvas = document.querySelector(selector);
      if (!(canvas instanceof HTMLCanvasElement)) {
        throw new Error(`plautus: no canvas at ${selector}`);
      }
      const w = canvas.width;
      const h = canvas.height;
      const dataUrl = canvas.toDataURL("image/png");
      // Copy onto a scratch canvas to read pixels: the page's canvas
      // may hold a WebGL context, and asking it for 2D would fail.
      const scratch = document.createElement("canvas");
      scratch.width = w;
      scratch.height = h;
      const ctx = scratch.getContext("2d", {
        colorSpace: "srgb",
        willReadFrequently: true,
      });
      if (!ctx) throw new Error("plautus: no 2D context to read with");
      ctx.drawImage(canvas, 0, 0);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      // Base64, because raw RGBA is too large for one protocol message.
      let binary = "";
      const chunk = 8192;
      for (let i = 0; i < pixels.length; i += chunk) {
        binary += String.fromCharCode.apply(
          null,
          Array.from(pixels.subarray(i, i + chunk)),
        );
      }
      const rgbaBase64 = btoa(binary);
      // A throwaway canvas so the renderer string is read the same way
      // every run, SwiftShader included.
      const probe = document.createElement("canvas");
      const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
      let renderer = "no-webgl";
      if (gl) {
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        if (ext) {
          const value: unknown = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
          if (typeof value === "string" && value.length > 0) {
            renderer = value;
          }
        }
        if (renderer === "no-webgl") {
          const version: unknown = gl.getParameter(gl.VERSION);
          if (typeof version === "string") renderer = version;
        }
      }
      return { dataUrl, renderer, width: w, height: h, rgbaBase64 };
    },
    options.selector ?? "#lens",
  );
  const base64 = result.dataUrl.includes(",")
    ? (result.dataUrl.split(",")[1] ?? "")
    : "";
  const bytes = new Uint8Array(Buffer.from(base64, "base64"));
  return {
    width: result.width,
    height: result.height,
    dataUrl: result.dataUrl,
    bytes,
    hash: hashBytes(bytes),
    renderer: result.renderer,
    rgba: new Uint8Array(Buffer.from(result.rgbaBase64, "base64")),
  };
}
