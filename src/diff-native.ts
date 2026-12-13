// Native pixel diff: `compareImages`' pixel loop, in
// process. The C core at `src/native/diff.c` is built
// once per source revision and loaded through Bun FFI,
// so a 740x500 compare runs its loop in native code with
// no process spawn and no new dependency. Without a C
// compiler the same counts come from the TypeScript
// loop below; either engine gives identical share and
// mean, since both implement one rule: each pixel is
// composited over an opaque background first, so alpha
// counts the way a screen shows it, a pixel differs when
// its largest channel difference passes the tolerance,
// and masked and trimmed pixels leave the counts. The same
// library unfilters PNG rows for `decodePng`.

import { dlopen, FFIType } from "bun:ffi";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { buildCacheDir, buildOnce } from "./build-cache.ts";
import type { DecodedImage, ParityMaskRect } from "./image.ts";

/** Options for the pixel loop, as `compareImages` takes them. */
export interface DiffRgbaOptions {
  /** Per-channel threshold; above it a pixel differs. Default 40. */
  readonly tolerance?: number;
  /** Rectangles excluded from the counts. */
  readonly mask?: readonly ParityMaskRect[];
  /** Border pixels excluded on every side. Default 0. */
  readonly trim?: number;
  /**
   * Opaque RGB both images composite over before comparing,
   * so a transparent pixel compares as what a screen shows.
   * Default white.
   */
  readonly background?: readonly [number, number, number];
}

/** What the pixel loop counted over the overlap. */
export interface RgbaDiff {
  /** Compared pixels whose largest channel difference passed the tolerance. */
  readonly differing: number;
  /** Sum of largest channel differences over compared pixels. */
  readonly total: number;
  /** Pixels the loop compared. */
  readonly compared: number;
  /** Trimmed or masked pixels over the overlap. */
  readonly masked: number;
}

const DEFAULT_TOLERANCE = 40;
const DEFAULT_BACKGROUND: readonly [number, number, number] = [255, 255, 255];

function channel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function backgroundOf(
  background: readonly [number, number, number] | undefined,
): readonly [number, number, number] {
  const [r = 255, g = 255, b = 255] = background ?? DEFAULT_BACKGROUND;
  return [channel(r), channel(g), channel(b)];
}

/**
 * Composites every pixel over an opaque background and
 * returns an opaque copy, with the same rounding the
 * pixel loops use, for diff sheets and callers that want
 * the bytes a screen shows. Default background white.
 */
export function compositeOver(
  image: DecodedImage,
  background?: readonly [number, number, number],
): DecodedImage {
  const [r, g, b] = backgroundOf(background);
  const src = image.rgba;
  const out = new Uint8Array(image.width * image.height * 4);
  for (let i = 0; i < out.length; i += 4) {
    const a = src[i + 3] ?? 255;
    out[i] = over(src[i] ?? 0, a, r);
    out[i + 1] = over(src[i + 1] ?? 0, a, g);
    out[i + 2] = over(src[i + 2] ?? 0, a, b);
    out[i + 3] = 255;
  }
  return { width: image.width, height: image.height, rgba: out };
}

// One channel composited over the background, in integers so
// the C loop gives the same byte: (c*a + bg*(255-a) + 127) /
// 255, floored.
function over(c: number, a: number, bg: number): number {
  if (a === 255) return c;
  return Math.floor((c * a + bg * (255 - a) + 127) / 255);
}

function isMasked(
  mask: readonly ParityMaskRect[],
  x: number,
  y: number,
): boolean {
  return mask.some(
    (rect) =>
      x >= rect.x &&
      x < rect.x + rect.width &&
      y >= rect.y &&
      y < rect.y + rect.height,
  );
}

/**
 * The TypeScript pixel loop, matching `compareImages`:
 * top-left overlap, both pixels composited over the
 * background, largest channel difference over the
 * tolerance differs, masked and trimmed pixels leave the
 * share and the mean. This
 * is the reference the native loop is held to, and the
 * fallback when no compiler is present.
 */
export function diffRgbaJs(
  actual: DecodedImage,
  expected: DecodedImage,
  options: DiffRgbaOptions = {},
): RgbaDiff {
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const mask = options.mask ?? [];
  const trim = options.trim ?? 0;
  const [bgR, bgG, bgB] = backgroundOf(options.background);
  const width = Math.min(actual.width, expected.width);
  const height = Math.min(actual.height, expected.height);
  const x0 = trim ? Math.min(trim, Math.max(0, Math.floor(width / 2))) : 0;
  const y0 = trim ? Math.min(trim, Math.max(0, Math.floor(height / 2))) : 0;
  const hasMask = mask.length > 0;
  let compared = 0;
  let differing = 0;
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < x0 || y < y0 || x >= width - x0 || y >= height - y0) continue;
      if (hasMask && isMasked(mask, x, y)) continue;
      const ai = (y * actual.width + x) * 4;
      const bi = (y * expected.width + x) * 4;
      const a = actual.rgba;
      const b = expected.rgba;
      const aa = a[ai + 3] ?? 255;
      const ba = b[bi + 3] ?? 255;
      const dr = Math.abs(
        over(a[ai] ?? 0, aa, bgR) - over(b[bi] ?? 0, ba, bgR),
      );
      const dg = Math.abs(
        over(a[ai + 1] ?? 0, aa, bgG) - over(b[bi + 1] ?? 0, ba, bgG),
      );
      const db = Math.abs(
        over(a[ai + 2] ?? 0, aa, bgB) - over(b[bi + 2] ?? 0, ba, bgB),
      );
      const diff = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
      total += diff;
      if (diff > tolerance) differing++;
      compared++;
    }
  }
  return {
    differing,
    total,
    compared,
    masked: width * height - compared,
  };
}

/**
 * Where the C source ships, relative to
 * this module: `src/native/diff.c`.
 */
export function nativeDiffSourcePath(): string {
  return join(import.meta.dir, "native", "diff.c");
}

function resolveCc(): string | null {
  for (const name of ["cc", "clang", "gcc"]) {
    const found = Bun.which(name);
    if (found !== null) return found;
  }
  return null;
}

/**
 * Whether this host can build and load the native diff:
 * darwin or linux with a C compiler. Off those hosts, or
 * without a compiler, `diffRgba` uses the TypeScript loop
 * with the same counts.
 */
export function diffNativeAvailable(): boolean {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return false;
  }
  return resolveCc() !== null;
}

function libraryName(): string {
  return process.platform === "darwin"
    ? "libparity-diff.dylib"
    : "libparity-diff.so";
}

function cacheDirFor(source: string): string {
  const revision = createHash("sha256")
    .update(readFileSync(source))
    .digest("hex")
    .slice(0, 16);
  return buildCacheDir(`diff-${revision}`);
}

function compileArgs(cc: string, source: string, library: string): string[] {
  if (process.platform === "darwin") {
    return [cc, "-O3", "-shared", "-dynamiclib", "-o", library, source];
  }
  return [cc, "-O3", "-shared", "-fPIC", "-o", library, source];
}

type ParityDiff = (
  a: Uint8Array,
  b: Uint8Array,
  aw: bigint,
  ah: bigint,
  bw: bigint,
  bh: bigint,
  w: bigint,
  h: bigint,
  tolerance: number,
  trim: number,
  bgR: bigint,
  bgG: bigint,
  bgB: bigint,
  masks: Float64Array,
  maskCount: bigint,
  outTotal: BigInt64Array,
  outCompared: BigInt64Array,
) => number;

type ParityUnfilter = (
  raw: Uint8Array,
  out: Uint8Array,
  height: bigint,
  rowBytes: bigint,
  bpp: bigint,
) => number;

interface NativeCore {
  readonly diff: ParityDiff;
  readonly unfilter: ParityUnfilter;
}

// The compiled library is process-wide identity, so it
// loads once and never retries.
const cache: { core: NativeCore | null; attempted: boolean } = {
  core: null,
  attempted: false,
};

function loadNative(): NativeCore | null {
  if (cache.core !== null) return cache.core;
  if (cache.attempted) return null;
  cache.attempted = true;
  if (!diffNativeAvailable()) return null;
  const compiler = resolveCc();
  if (compiler === null) return null;
  const source = nativeDiffSourcePath();
  if (!existsSync(source)) return null;
  try {
    const cacheDir = cacheDirFor(source);
    const path = join(cacheDir, libraryName());
    const built = buildOnce(
      path,
      (temporary) =>
        Bun.spawnSync(compileArgs(compiler, source, temporary)).exitCode === 0,
    );
    if (!built) return null;
    const lib = dlopen(path, {
      parity_diff: {
        args: [
          FFIType.ptr,
          FFIType.ptr,
          FFIType.i64,
          FFIType.i64,
          FFIType.i64,
          FFIType.i64,
          FFIType.i64,
          FFIType.i64,
          FFIType.f64,
          FFIType.f64,
          FFIType.i64,
          FFIType.i64,
          FFIType.i64,
          FFIType.ptr,
          FFIType.i64,
          FFIType.ptr,
          FFIType.ptr,
        ],
        returns: FFIType.i64,
      },
      parity_unfilter: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.i64, FFIType.i64, FFIType.i64],
        returns: FFIType.i64,
      },
    });
    const fn = lib.symbols.parity_diff;
    const unfilterFn = lib.symbols.parity_unfilter;
    const diff: ParityDiff = (
      a,
      b,
      aw,
      ah,
      bw,
      bh,
      w,
      h,
      tolerance,
      trim,
      bgR,
      bgG,
      bgB,
      masks,
      maskCount,
      outTotal,
      outCompared,
    ): number =>
      Number(
        fn(
          a,
          b,
          aw,
          ah,
          bw,
          bh,
          w,
          h,
          tolerance,
          trim,
          bgR,
          bgG,
          bgB,
          masks,
          maskCount,
          outTotal,
          outCompared,
        ),
      );
    const unfilter: ParityUnfilter = (raw, out, height, rowBytes, bpp) =>
      Number(unfilterFn(raw, out, height, rowBytes, bpp));
    cache.core = { diff, unfilter };
    return cache.core;
  } catch {
    return null;
  }
}

/**
 * Builds and loads the native diff for `diffRgba`,
 * without waiting for its first comparison. Returns
 * whether the native loop is loaded; false means the
 * TypeScript loop runs instead.
 */
export function ensureNativeDiff(): boolean {
  return loadNative() !== null;
}

/** Whether `diffRgba` is running the native loop now. */
export function diffRgbaNative(): boolean {
  return loadNative() !== null;
}

function checkDecoded(image: DecodedImage): void {
  if (image.rgba.length < image.width * image.height * 4) {
    throw new Error("plautus: RGBA shorter than the image size");
  }
}

function maskBytes(mask: readonly ParityMaskRect[]): Float64Array {
  const out = new Float64Array(mask.length * 4);
  for (let i = 0; i < mask.length; i++) {
    const rect = mask[i];
    if (rect === undefined) throw new Error("plautus: missing mask rect");
    out[i * 4] = rect.x;
    out[i * 4 + 1] = rect.y;
    out[i * 4 + 2] = rect.width;
    out[i * 4 + 3] = rect.height;
  }
  return out;
}

/**
 * Runs the pixel loop over two decoded images, natively
 * in process when the compile loaded, else in
 * TypeScript. Both engines give the same counts, so a
 * consumer can hold one against the other.
 */
export function diffRgba(
  actual: DecodedImage,
  expected: DecodedImage,
  options: DiffRgbaOptions = {},
): RgbaDiff {
  checkDecoded(actual);
  checkDecoded(expected);
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE;
  const mask = options.mask ?? [];
  const trim = options.trim ?? 0;
  const [bgR, bgG, bgB] = backgroundOf(options.background);
  const width = Math.min(actual.width, expected.width);
  const height = Math.min(actual.height, expected.height);
  const native = loadNative();
  if (native === null) {
    return diffRgbaJs(actual, expected, options);
  }
  const outTotal = new BigInt64Array(1);
  const outCompared = new BigInt64Array(1);
  const differing = native.diff(
    actual.rgba,
    expected.rgba,
    BigInt(actual.width),
    BigInt(actual.height),
    BigInt(expected.width),
    BigInt(expected.height),
    BigInt(width),
    BigInt(height),
    tolerance,
    trim,
    BigInt(bgR),
    BigInt(bgG),
    BigInt(bgB),
    maskBytes(mask),
    BigInt(mask.length),
    outTotal,
    outCompared,
  );
  const total = Number(outTotal[0] ?? 0n);
  const compared = Number(outCompared[0] ?? 0n);
  return { differing, total, compared, masked: width * height - compared };
}

// Null when the core didn't load, so `decodePng` unfilters in
// TypeScript instead; else what `parity_unfilter` returns: -1, or
// the first filter byte past 4.
export function unfilterNative(
  raw: Uint8Array,
  out: Uint8Array,
  height: number,
  rowBytes: number,
  bpp: number,
): number | null {
  const native = loadNative();
  if (native === null) return null;
  if (raw.length < height * (rowBytes + 1) || out.length < height * rowBytes) {
    throw new Error("plautus: PNG rows shorter than the image size");
  }
  return native.unfilter(
    raw,
    out,
    BigInt(height),
    BigInt(rowBytes),
    BigInt(bpp),
  );
}

// A byte-equal pair has no pixels to loop over, so its counts come
// from the loop's rule (`x >= rect.x && x < rect.x + rect.width`,
// the same for y) by row spans, not pixel by pixel.
export function countCompared(
  width: number,
  height: number,
  options: Pick<DiffRgbaOptions, "trim" | "mask"> = {},
): number {
  const trim = options.trim ?? 0;
  const mask = options.mask ?? [];
  const x0 = trim ? Math.min(trim, Math.max(0, Math.floor(width / 2))) : 0;
  const y0 = trim ? Math.min(trim, Math.max(0, Math.floor(height / 2))) : 0;
  // invariant: an integer x passes `x >= b` from ceil(b), and
  // `x < b` below ceil(b); a NaN bound leaves a span empty, as it
  // fails both.
  const xFrom = Math.max(0, Math.ceil(x0));
  const xTo = Math.min(width, Math.ceil(width - x0));
  const yFrom = Math.max(0, Math.ceil(y0));
  const yTo = Math.min(height, Math.ceil(height - y0));
  if (!(xTo > xFrom) || !(yTo > yFrom)) return 0;
  const span = xTo - xFrom;
  if (mask.length === 0) return span * (yTo - yFrom);
  let compared = 0;
  const spans: [number, number][] = [];
  for (let y = yFrom; y < yTo; y++) {
    spans.length = 0;
    for (const rect of mask) {
      if (!(y >= rect.y && y < rect.y + rect.height)) continue;
      const from = Math.max(xFrom, Math.ceil(rect.x));
      const to = Math.min(xTo, Math.ceil(rect.x + rect.width));
      if (to > from) spans.push([from, to]);
    }
    if (spans.length === 0) {
      compared += span;
      continue;
    }
    spans.sort((a, b) => a[0] - b[0]);
    let covered = 0;
    let end = xFrom;
    for (const [from, to] of spans) {
      const start = from > end ? from : end;
      if (to > start) covered += to - start;
      if (to > end) end = to;
    }
    compared += span - covered;
  }
  return compared;
}
