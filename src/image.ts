// Parity image matchers: `toMatchImage` compares received
// screenshot bytes against expected bytes or a named baseline
// on disk, pixel by pixel with tolerance, mask, and trim, and
// reports the differing share, the mean difference, and a
// diff sheet path.

import { Buffer } from "node:buffer";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { deflateSync } from "node:zlib";

import {
  ACCEPT,
  baselineFailure,
  type BaselineOptions,
  type BaselineState,
  isNamedBaseline,
  type NamedBaseline,
  settleBaseline,
  shownPath,
} from "./baseline.ts";
import {
  compositeOver,
  countCompared,
  diffRgba,
  unfilterNative,
} from "./diff-native.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import { count, failureMessage, percent, sig } from "./message.ts";

// A per-channel difference this small can't be seen, so it passes.
export const PARITY_TOLERANCE = 40;
// Another renderer antialiases its own way, so this share of pixels
// may differ against an image it drew.
export const PARITY_MAX_DIFFS_PERCENT = 3;
// The share a named baseline allows: none, since the baseline was drawn
// by the same browser on the same platform, and 3% of a 1280 by 720
// shot is a whole card restyled.
export const BASELINE_MAX_DIFFS_PERCENT = 0;
export const PARITY_DIFF_GAP = 24;

/** A rectangle to exclude from a comparison, in pixels. */
export interface MaskRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Options for comparing two images. */
export interface ImageMatchOptions {
  /** Per-channel threshold; above it a pixel differs. Default 40. */
  readonly tolerance?: number;
  /** Rectangles excluded from the share and the mean. */
  readonly mask?: readonly MaskRect[];
  /** Border pixels excluded on every side. Default 0. */
  readonly trim?: number;
  /**
   * Differing share percent no larger than this still passes.
   * Default 3 against an expected image, 0 against a named baseline.
   */
  readonly maxDiffsPercent?: number;
  /** When set, write the side-by-side diff sheet here. */
  readonly diffPath?: string;
  /**
   * `"match"` (the default) fails images of different sizes, so a
   * truncated or overflowing render can't pass on its overlap.
   * `"overlap"` compares the top-left overlap alone.
   */
  readonly sizes?: "match" | "overlap";
  /**
   * Opaque RGB both images composite over before comparing, so a
   * transparent pixel compares as the color a screen shows behind it.
   * Default white.
   */
  readonly background?: readonly [number, number, number];
}

/** What a pixel comparison found. */
export interface ImageDiffReport {
  readonly actualWidth: number;
  readonly actualHeight: number;
  readonly expectedWidth: number;
  readonly expectedHeight: number;
  readonly width: number;
  readonly height: number;
  readonly pixelsCompared: number;
  readonly pixelsDiffering: number;
  readonly pixelsMasked: number;
  /** Whether the two images differ in width or height. */
  readonly sizeMismatch: boolean;
  /** Differing pixels as a percent of compared pixels. */
  readonly share: number;
  /** Mean per-pixel max-channel difference, 0 to 255. */
  readonly mean: number;
  /** The mean as a fraction, mean divided by 255. */
  readonly meanNormalized: number;
  readonly pass: boolean;
  readonly diffPath?: string;
}

/** A PNG's width and height, as `sips` reports them. */
export interface PngSize {
  readonly width: number;
  readonly height: number;
}

/** Decoded PNG pixels, row-major RGBA, 8 bits per channel. */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

const PNG_SIGNATURE: readonly number[] = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE: readonly number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(bytes: Uint8Array, start: number, length: number): number {
  let crc = 0xffffffff;
  for (let i = 0; i < length; i++) {
    const index = (crc ^ (bytes[start + i] ?? 0)) & 0xff;
    crc = (CRC_TABLE[index] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readU32(view: DataView, offset: number): number {
  return view.getUint32(offset, false);
}

function chunkName(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function channelsFor(colorType: number): number {
  if (colorType === 0) return 1;
  if (colorType === 2) return 3;
  if (colorType === 3) return 1;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  throw new Error(`plautus: unsupported PNG color type ${colorType}`);
}

// Reads a PNG's width and height from its IHDR chunk, without
// decoding pixels: the same numbers `sips -g pixelWidth` and
// `sips -g pixelHeight` report. Throws on a non-PNG or a
// truncated header.
export function pngSize(png: Uint8Array): PngSize {
  if (png.length < 24 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) {
    throw new Error("plautus: not a PNG image");
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (readU32(view, 8) !== 13 || chunkName(png, 12) !== "IHDR") {
    throw new Error("plautus: PNG has no IHDR");
  }
  const width = readU32(view, 16);
  const height = readU32(view, 20);
  if (width === 0 || height === 0) throw new Error("plautus: PNG has no IHDR");
  return { width, height };
}

interface PngParts {
  readonly width: number;
  readonly height: number;
  readonly colorType: number;
  readonly palette: Uint8Array | undefined;
  readonly stream: Uint8Array<ArrayBuffer>;
}

function ownsArrayBuffer(
  bytes: Uint8Array | undefined,
): bytes is Uint8Array<ArrayBuffer> {
  return bytes !== undefined && bytes.buffer instanceof ArrayBuffer;
}

function readParts(png: Uint8Array): PngParts {
  if (png.length < 8 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) {
    throw new Error("plautus: not a PNG image");
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  let palette: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  let seenIend = false;
  while (offset + 8 <= png.length) {
    const length = readU32(view, offset);
    const name = chunkName(png, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > png.length) {
      throw new Error(`plautus: truncated PNG chunk ${name}`);
    }
    if (name === "IHDR") {
      width = readU32(view, dataStart);
      height = readU32(view, dataStart + 4);
      const bitDepth = png[dataStart + 8] ?? 0;
      colorType = png[dataStart + 9] ?? 0;
      const interlace = png[dataStart + 12] ?? 0;
      if (bitDepth !== 8) {
        throw new Error(`plautus: unsupported PNG bit depth ${bitDepth}`);
      }
      if (interlace !== 0) throw new Error("plautus: interlaced PNG");
    } else if (name === "PLTE") {
      palette = png.subarray(dataStart, dataEnd);
    } else if (name === "IDAT") {
      idat.push(png.subarray(dataStart, dataEnd));
    } else if (name === "IEND") {
      seenIend = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (width === 0 || height === 0) throw new Error("plautus: PNG has no IHDR");
  if (!seenIend) throw new Error("plautus: truncated PNG");
  // A lone IDAT chunk inflates where it sits, so the stream isn't
  // copied first.
  const only = idat.length === 1 ? idat[0] : undefined;
  const stream = ownsArrayBuffer(only) ? only : concatBytes(idat);
  return { width, height, colorType, palette, stream };
}

/** Unfilters `height` rows of `rowBytes` from `raw` into `out`. */
type Unfilter = (
  raw: Uint8Array,
  out: Uint8Array,
  height: number,
  rowBytes: number,
  bpp: number,
) => void;

function badFilter(filter: number): Error {
  return new Error(`plautus: unsupported PNG filter ${filter}`);
}

// perf[decode only typescript]: one loop per filter type, no
// per-byte filter branch: a 1280x8000 page decodes in 66.0 ms, not
// the 178 ms of the decoder that branched per byte.
function unfilterJs(
  raw: Uint8Array,
  out: Uint8Array,
  height: number,
  rowBytes: number,
  bpp: number,
): void {
  const head = Math.min(bpp, rowBytes);
  for (let y = 0; y < height; y++) {
    const src = y * (rowBytes + 1) + 1;
    const filter = raw[src - 1] ?? 0;
    const row = y * rowBytes;
    const up = row - rowBytes;
    if (filter === 0 || (filter === 2 && y === 0)) {
      out.set(raw.subarray(src, src + rowBytes), row);
    } else if (filter === 1 || (filter === 4 && y === 0)) {
      // Paeth with no row above picks the left byte: Sub.
      out.set(raw.subarray(src, src + head), row);
      for (let i = head; i < rowBytes; i++) {
        out[row + i] = (raw[src + i] ?? 0) + (out[row + i - bpp] ?? 0);
      }
    } else if (filter === 2) {
      for (let i = 0; i < rowBytes; i++) {
        out[row + i] = (raw[src + i] ?? 0) + (out[up + i] ?? 0);
      }
    } else if (filter === 3) {
      for (let i = 0; i < head; i++) {
        const above = y === 0 ? 0 : (out[up + i] ?? 0);
        out[row + i] = (raw[src + i] ?? 0) + (above >> 1);
      }
      for (let i = head; i < rowBytes; i++) {
        const above = y === 0 ? 0 : (out[up + i] ?? 0);
        const left = out[row + i - bpp] ?? 0;
        out[row + i] = (raw[src + i] ?? 0) + ((left + above) >> 1);
      }
    } else if (filter === 4) {
      // With no left byte, Paeth picks the byte above.
      for (let i = 0; i < head; i++) {
        out[row + i] = (raw[src + i] ?? 0) + (out[up + i] ?? 0);
      }
      for (let i = head; i < rowBytes; i++) {
        const a = out[row + i - bpp] ?? 0;
        const b = out[up + i] ?? 0;
        const c = out[up + i - bpp] ?? 0;
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - c - c);
        const predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        out[row + i] = (raw[src + i] ?? 0) + predictor;
      }
    } else {
      throw badFilter(filter);
    }
  }
}

// The C core when it loaded, else the TypeScript loop: the same
// bytes either way.
// perf[decode only]: the C core decodes a 1280x8000 page in 15.4 ms,
// a quarter of the TypeScript loop's 66.0.
const unfilterAny: Unfilter = (raw, out, height, rowBytes, bpp) => {
  const result = unfilterNative(raw, out, height, rowBytes, bpp);
  if (result === null) unfilterJs(raw, out, height, rowBytes, bpp);
  else if (result !== -1) throw badFilter(result);
};

// perf[inflate bun zlib]: Bun's inflate, 12.2 ms on a 1280x8000
// page, not node:zlib's 16.2; libdeflate is no faster.
function inflate(stream: Uint8Array<ArrayBuffer>): Uint8Array {
  try {
    return Bun.inflateSync(stream, { windowBits: 15, library: "zlib" });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`plautus: PNG pixel data does not inflate: ${reason}`, {
      cause: error,
    });
  }
}

function decodeWith(png: Uint8Array, unfilter: Unfilter): DecodedImage {
  const { width, height, colorType, palette, stream } = readParts(png);
  const channels = channelsFor(colorType);
  const bytesPerRow = width * channels;
  const raw = inflate(stream);
  const expected = height * (1 + bytesPerRow);
  if (raw.length !== expected) {
    throw new Error(
      `plautus: PNG pixel data has ${raw.length} bytes, expected ${expected}`,
    );
  }
  const unfiltered = new Uint8Array(height * bytesPerRow);
  unfilter(raw, unfiltered, height, bytesPerRow, channels);
  return {
    width,
    height,
    rgba:
      colorType === 6
        ? unfiltered
        : toRgba(unfiltered, width * height, colorType, palette),
  };
}

// Decodes an 8-bit non-interlaced PNG to RGBA. Interlaced PNGs
// and bit depths other than 8 fail, since screenshots are
// neither; everything else converts to RGBA row-major. Rows
// unfilter in the C core when it loaded (see `diffRgbaNative`),
// else in TypeScript, to the same bytes.
export function decodePng(png: Uint8Array): DecodedImage {
  return decodeWith(png, unfilterAny);
}

// `decodePng` with rows unfiltered in TypeScript alone: the
// reference the C core is held to, and the fallback without
// a compiler.
export function decodePngJs(png: Uint8Array): DecodedImage {
  return decodeWith(png, unfilterJs);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// One loop per color type, so no pixel branches on it.
function toRgba(
  bytes: Uint8Array,
  pixels: number,
  colorType: number,
  palette: Uint8Array | undefined,
): Uint8Array {
  const rgba = new Uint8Array(pixels * 4);
  if (colorType === 2) {
    for (let i = 0, s = 0, d = 0; i < pixels; i++, s += 3, d += 4) {
      rgba[d] = bytes[s] ?? 0;
      rgba[d + 1] = bytes[s + 1] ?? 0;
      rgba[d + 2] = bytes[s + 2] ?? 0;
      rgba[d + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0, d = 0; i < pixels; i++, d += 4) {
      const gray = bytes[i] ?? 0;
      rgba[d] = gray;
      rgba[d + 1] = gray;
      rgba[d + 2] = gray;
      rgba[d + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, s = 0, d = 0; i < pixels; i++, s += 2, d += 4) {
      const gray = bytes[s] ?? 0;
      rgba[d] = gray;
      rgba[d + 1] = gray;
      rgba[d + 2] = gray;
      rgba[d + 3] = bytes[s + 1] ?? 255;
    }
  } else if (colorType === 3) {
    if (!palette) throw new Error("plautus: palette PNG without PLTE");
    for (let i = 0, d = 0; i < pixels; i++, d += 4) {
      const index = (bytes[i] ?? 0) * 3;
      rgba[d] = palette[index] ?? 0;
      rgba[d + 1] = palette[index + 1] ?? 0;
      rgba[d + 2] = palette[index + 2] ?? 0;
      rgba[d + 3] = 255;
    }
  }
  return rgba;
}

// The CRC reads the name and data back from `out` in place, so no
// chunk is copied a second time to checksum it.
function writeChunk(
  out: Uint8Array,
  at: number,
  name: string,
  data: Uint8Array,
): number {
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(at, data.length);
  for (let i = 0; i < 4; i++) out[at + 4 + i] = name.charCodeAt(i);
  out.set(data, at + 8);
  view.setUint32(at + 8 + data.length, crc32(out, at + 4, 4 + data.length));
  return at + 12 + data.length;
}

// Rows go unfiltered, since only diff sheets and fixtures are encoded
// and neither needs to be small.
export function encodePng(
  width: number,
  height: number,
  rgba: Uint8Array,
): Uint8Array {
  if (rgba.length !== width * height * 4) {
    throw new Error(
      `plautus: RGBA has ${rgba.length} bytes for ${width}x${height}`,
    );
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), rowStart + 1);
  }
  const idat = deflateSync(raw);
  const out = new Uint8Array(PNG_SIGNATURE.length + 12 * 3 + 13 + idat.length);
  out.set(PNG_SIGNATURE, 0);
  let at = writeChunk(out, PNG_SIGNATURE.length, "IHDR", ihdr);
  at = writeChunk(out, at, "IDAT", idat);
  writeChunk(out, at, "IEND", new Uint8Array(0));
  return out;
}

// The tint the diff panel gives masked and trimmed pixels, so an
// excluded difference never reads as a failing red one.
const EXCLUDED_TINT: readonly [number, number, number] = [205, 220, 245];

function excluded(
  x: number,
  y: number,
  width: number,
  height: number,
  trim: number,
  mask: readonly MaskRect[],
): boolean {
  const x0 = trim ? Math.min(trim, Math.max(0, Math.floor(width / 2))) : 0;
  const y0 = trim ? Math.min(trim, Math.max(0, Math.floor(height / 2))) : 0;
  if (x < x0 || y < y0 || x >= width - x0 || y >= height - y0) return true;
  return mask.some(
    (rect) =>
      x >= rect.x &&
      x < rect.x + rect.width &&
      y >= rect.y &&
      y < rect.y + rect.height,
  );
}

function diffSheet(
  actual: DecodedImage,
  expected: DecodedImage,
  width: number,
  height: number,
  tolerance: number,
  trim: number,
  mask: readonly MaskRect[],
): Uint8Array {
  const gap = PARITY_DIFF_GAP;
  const sheetWidth = width * 3 + gap * 2;
  const sheet = new Uint8Array(sheetWidth * height * 4);
  for (let i = 0; i < sheet.length; i += 4) {
    sheet[i] = 255;
    sheet[i + 1] = 255;
    sheet[i + 2] = 255;
    sheet[i + 3] = 255;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * actual.width + x) * 4;
      const left = (y * sheetWidth + x) * 4;
      const mid = (y * sheetWidth + x + width + gap) * 4;
      const expectedSrc = (y * expected.width + x) * 4;
      const right = (y * sheetWidth + x + (width + gap) * 2) * 4;
      sheet[left] = actual.rgba[src] ?? 0;
      sheet[left + 1] = actual.rgba[src + 1] ?? 0;
      sheet[left + 2] = actual.rgba[src + 2] ?? 0;
      sheet[left + 3] = 255;
      sheet[mid] = expected.rgba[expectedSrc] ?? 0;
      sheet[mid + 1] = expected.rgba[expectedSrc + 1] ?? 0;
      sheet[mid + 2] = expected.rgba[expectedSrc + 2] ?? 0;
      sheet[mid + 3] = 255;
      const diff = maxChannelDiff(actual.rgba, src, expected.rgba, expectedSrc);
      if (excluded(x, y, width, height, trim, mask)) {
        sheet[right] = EXCLUDED_TINT[0];
        sheet[right + 1] = EXCLUDED_TINT[1];
        sheet[right + 2] = EXCLUDED_TINT[2];
      } else if (diff > tolerance) {
        sheet[right] = 220;
        sheet[right + 1] = 40;
        sheet[right + 2] = 90;
      } else {
        const gray = Math.max(
          0,
          Math.min(255, Math.round(235 - (actual.rgba[src] ?? 0) * 0.08)),
        );
        sheet[right] = gray;
        sheet[right + 1] = gray;
        sheet[right + 2] = gray;
      }
      sheet[right + 3] = 255;
    }
  }
  return encodePng(sheetWidth, height, sheet);
}

function maxChannelDiff(
  a: Uint8Array,
  ai: number,
  b: Uint8Array,
  bi: number,
): number {
  return Math.max(
    Math.abs((a[ai] ?? 0) - (b[bi] ?? 0)),
    Math.abs((a[ai + 1] ?? 0) - (b[bi + 1] ?? 0)),
    Math.abs((a[ai + 2] ?? 0) - (b[bi + 2] ?? 0)),
  );
}

// perf[byte compare]: memcmp through a Buffer view, 58.5 µs on a
// 2.1 MB PNG, not 164 µs for two `Bun.hash` calls.
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b);
}

// A comparison's counts, before any diff sheet: `decoded` is unset
// when the PNG bytes were equal, so nothing was decoded.
interface Measured {
  readonly report: ImageDiffReport;
  readonly decoded: readonly [DecodedImage, DecodedImage] | undefined;
}

function reportOf(
  actual: PngSize,
  expected: PngSize,
  counted: {
    compared: number;
    differing: number;
    masked: number;
    total: number;
  },
  options: ImageMatchOptions,
): ImageDiffReport {
  const maxDiffsPercent = options.maxDiffsPercent ?? PARITY_MAX_DIFFS_PERCENT;
  const { compared, differing, masked, total } = counted;
  const share = compared === 0 ? 0 : (differing / compared) * 100;
  const mean = compared === 0 ? 0 : total / compared;
  const sizeMismatch =
    actual.width !== expected.width || actual.height !== expected.height;
  const sizesOk = !sizeMismatch || options.sizes === "overlap";
  return {
    actualWidth: actual.width,
    actualHeight: actual.height,
    expectedWidth: expected.width,
    expectedHeight: expected.height,
    width: Math.min(actual.width, expected.width),
    height: Math.min(actual.height, expected.height),
    pixelsCompared: compared,
    pixelsDiffering: differing,
    pixelsMasked: masked,
    sizeMismatch,
    share,
    mean,
    meanNormalized: mean / 255,
    pass: sizesOk && share <= maxDiffsPercent,
  };
}

function measure(
  actualPng: Uint8Array,
  expectedPng: Uint8Array,
  options: ImageMatchOptions,
): Measured {
  const mask = options.mask ?? [];
  const trim = options.trim ?? 0;
  if (sameBytes(actualPng, expectedPng)) {
    // Equal bytes decode to equal pixels: nothing differs, so the
    // counts follow from the size alone, read from IHDR.
    const size = pngSize(actualPng);
    const compared = countCompared(size.width, size.height, { trim, mask });
    const masked = size.width * size.height - compared;
    const counted = { compared, differing: 0, masked, total: 0 };
    return {
      report: reportOf(size, size, counted, options),
      decoded: undefined,
    };
  }
  const actual = decodePng(actualPng);
  const expected = decodePng(expectedPng);
  const background = options.background;
  const counted = diffRgba(actual, expected, {
    tolerance: options.tolerance ?? PARITY_TOLERANCE,
    mask,
    trim,
    ...(background ? { background } : {}),
  });
  return {
    report: reportOf(actual, expected, counted, options),
    decoded: [actual, expected],
  };
}

// Writes the side-by-side sheet for a measured pair, decoding
// only when the short circuit skipped it.
function writeSheet(
  measured: Measured,
  actualPng: Uint8Array,
  expectedPng: Uint8Array,
  options: ImageMatchOptions,
  diffPath: string,
): ImageDiffReport {
  const [actual, expected] = measured.decoded ?? [
    decodePng(actualPng),
    decodePng(expectedPng),
  ];
  const background = options.background;
  const sheet = diffSheet(
    compositeOver(actual, background),
    compositeOver(expected, background),
    measured.report.width,
    measured.report.height,
    options.tolerance ?? PARITY_TOLERANCE,
    options.trim ?? 0,
    options.mask ?? [],
  );
  mkdirSync(dirname(diffPath) || ".", { recursive: true });
  writeFileSync(diffPath, sheet);
  return { ...measured.report, diffPath };
}

// A sheet when `diffPath` asks for one, except for a byte-equal
// pair that passes: its sheet would show no difference, so it is
// neither decoded nor written, and the report has no `diffPath`.
function settleSheet(
  measured: Measured,
  actualPng: Uint8Array,
  expectedPng: Uint8Array,
  options: ImageMatchOptions,
  diffPath: string | undefined,
): ImageDiffReport {
  if (diffPath === undefined || diffPath === "") return measured.report;
  if (measured.decoded === undefined && measured.report.pass) {
    return measured.report;
  }
  return writeSheet(measured, actualPng, expectedPng, options, diffPath);
}

/**
 * Compares two PNGs pixel by pixel, as the side-by-side check
 * does: both composite over an opaque background, a pixel differs when its
 * largest channel difference passes the tolerance, and the share is over
 * compared pixels alone. Masked and trimmed pixels leave the share and the
 * mean. Images of different sizes fail unless `sizes` is `"overlap"`.
 * Byte-equal PNGs pass at 0% without decoding, and write no diff sheet.
 */
export function compareImages(
  actualPng: Uint8Array,
  expectedPng: Uint8Array,
  options: ImageMatchOptions = {},
): ImageDiffReport {
  const measured = measure(actualPng, expectedPng, options);
  return settleSheet(
    measured,
    actualPng,
    expectedPng,
    options,
    options.diffPath,
  );
}

function asBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return undefined;
}

// A pass reads only under `.not`, so it says the match it found; a
// failure says how much changed, what was allowed, and the sheet to
// open, with how to accept it when a baseline was the expectation.
function reportMessage(
  report: ImageDiffReport,
  hint: string,
  maxDiffsPercent: number,
  baseline: boolean,
): string {
  const sheet = report.diffPath ? [`see ${shownPath(report.diffPath)}`] : [];
  const accept = baseline ? [ACCEPT] : [];
  if (report.pass) {
    return failureMessage(hint, {
      mark: "pass",
      verdict: "Images match",
      qualifier: `${count(report.pixelsDiffering)} of ${count(report.pixelsCompared)} pixels changed`,
    });
  }
  if (report.sizeMismatch) {
    return failureMessage(hint, {
      verdict: `Size changed: ${report.expectedWidth} × ${report.expectedHeight} → ${report.actualWidth} × ${report.actualHeight}`,
      footer: [
        ...sheet,
        'sizes: "overlap" compares the top-left overlap alone',
        ...accept,
      ],
    });
  }
  return failureMessage(hint, {
    verdict: `${percent(report.share)} of pixels changed`,
    qualifier:
      maxDiffsPercent === 0
        ? "none allowed"
        : `${sig(maxDiffsPercent)}% allowed`,
    footer: [...sheet, ...accept],
  });
}

function imageFailure(
  hint: string,
  received: unknown,
  expected: unknown,
  reason: string,
): MatcherReturnType {
  return {
    pass: false,
    name: "toMatchImage",
    actual: received,
    expected,
    message: () =>
      failureMessage(hint, {
        verdict: "Couldn't compare the images",
        body: [`  ${reason.replace(/^plautus: /, "")}`],
      }),
  };
}

function compareReport(
  hint: string,
  received: unknown,
  expected: unknown,
  actualBytes: Uint8Array,
  expectedBytes: Uint8Array,
  options: ImageMatchOptions,
): ImageDiffReport | MatcherReturnType {
  try {
    return compareImages(actualBytes, expectedBytes, options);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return imageFailure(hint, received, expected, reason);
  }
}

function isReport(
  value: ImageDiffReport | MatcherReturnType,
): value is ImageDiffReport {
  return "pixelsCompared" in value;
}

// A named baseline: settle it on disk, then compare the received bytes
// against the stored ones. A failing compare writes its diff sheet to
// the artifacts directory unless the options name a `diffPath`.
function matchNamedImage(
  hint: string,
  received: unknown,
  actualBytes: Uint8Array,
  name: string,
  options: ImageMatchOptions & BaselineOptions,
): MatcherReturnType {
  let state: BaselineState;
  try {
    state = settleBaseline(name, "image", actualBytes, options, (previous) =>
      pixelsChanged(actualBytes, previous, options),
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return imageFailure(hint, received, name, reason);
  }
  if (state.status !== "stored") {
    const settled = state;
    return {
      pass: settled.status === "written",
      name: "toMatchImage",
      actual: received,
      expected: settled.path,
      message: () => failureMessage(hint, baselineFailure(settled)),
    };
  }
  // A failing compare writes its sheet from the pixels it already
  // decoded, so the pair decodes once.
  let report: ImageDiffReport;
  const maxDiffsPercent = options.maxDiffsPercent ?? BASELINE_MAX_DIFFS_PERCENT;
  try {
    const measured = measure(actualBytes, state.bytes, {
      ...options,
      maxDiffsPercent,
    });
    const diffPath =
      options.diffPath ||
      (measured.report.pass ? undefined : state.artifactPath);
    report = settleSheet(measured, actualBytes, state.bytes, options, diffPath);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return imageFailure(hint, received, state.path, reason);
  }
  return {
    pass: report.pass,
    name: "toMatchImage",
    expected: report,
    actual: report,
    message: () => reportMessage(report, hint, maxDiffsPercent, true),
  };
}

interface ShootablePage {
  screenshot(): Promise<Uint8Array>;
}

function isShootable(value: unknown): value is ShootablePage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "screenshot") === "function"
  );
}

function toMatchImage(
  this: ExpectMatcherState,
  received: unknown,
  expected: Uint8Array | string | NamedBaseline,
  options: ImageMatchOptions & BaselineOptions = {},
): MatcherReturnType {
  const hint = this.utils.matcherHint("toMatchImage", "received", "expected", {
    isNot: this.isNot,
  });
  return matchImage(hint, received, asBytes(received), expected, options);
}

// toMatchImage stays synchronous, so a call on bytes needs no await; a
// page takes its own matcher, whose failure, being async, frames at the
// test's line rather than the matcher's.
function toMatchScreenshot(
  this: ExpectMatcherState,
  received: unknown,
  expected: Uint8Array | string | NamedBaseline,
  options: ImageMatchOptions & BaselineOptions = {},
): Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint("toMatchScreenshot", "page", "expected", {
    isNot: this.isNot,
  });
  if (!isShootable(received)) {
    return Promise.resolve(
      imageFailure(
        hint,
        received,
        expected,
        "toMatchScreenshot takes a page or a locator; use toMatchImage for PNG bytes",
      ),
    );
  }
  return received
    .screenshot()
    .then((png) =>
      matchImage(hint, received, new Uint8Array(png), expected, options),
    );
}

function matchImage(
  hint: string,
  received: unknown,
  actualBytes: Uint8Array | undefined,
  expected: Uint8Array | string | NamedBaseline,
  options: ImageMatchOptions & BaselineOptions,
): MatcherReturnType {
  const name =
    typeof expected === "string"
      ? expected
      : isNamedBaseline(expected)
        ? expected.name
        : undefined;
  if (actualBytes !== undefined && name !== undefined) {
    return matchNamedImage(hint, received, actualBytes, name, options);
  }
  const expectedBytes = asBytes(expected);
  if (actualBytes === undefined || expectedBytes === undefined) {
    return imageFailure(
      hint,
      received,
      expected,
      "toMatchImage takes PNG bytes, held to PNG bytes or a baseline's name",
    );
  }
  const report = compareReport(
    hint,
    received,
    expected,
    actualBytes,
    expectedBytes,
    options,
  );
  if (!isReport(report)) return report;
  return {
    pass: report.pass,
    name: "toMatchImage",
    expected: report,
    actual: report,
    message: () =>
      reportMessage(
        report,
        hint,
        options.maxDiffsPercent ?? PARITY_MAX_DIFFS_PERCENT,
        false,
      ),
  };
}

// An update names what changed, since a line that only names the file
// leaves the reviewer to open every one.
function pixelsChanged(
  actual: Uint8Array,
  previous: Uint8Array,
  options: ImageMatchOptions,
): string {
  const { diffPath: _sheet, ...compare } = options;
  const report = compareImages(actual, previous, compare);
  return report.sizeMismatch
    ? `size ${report.expectedWidth} × ${report.expectedHeight} → ${report.actualWidth} × ${report.actualHeight}`
    : `${percent(report.share)} of pixels changed`;
}

// index.ts spreads these into `matchers`, so a test extends with one
// object.
// The image matchers for `expect.extend`. Extend `statius`'s
// `expect` with them to get `toMatchImage`: PNG bytes against PNG
// bytes, or against a named baseline on disk, compared with options;
// and `toMatchScreenshot`, the same on a page or locator it
// shoots, awaited.
export const imageParityMatchers: {
  readonly toMatchImage: typeof toMatchImage;
  readonly toMatchScreenshot: typeof toMatchScreenshot;
} = { toMatchImage, toMatchScreenshot };

// Pixel reads on a decoded screenshot, in the test process, so a test
// needn't send a PNG back into the page and draw it on a canvas. Colors
// go in and come out as CSS strings, `rgb(r, g, b)` as getComputedStyle
// writes them, so a pixel compares with a style it read. They live here
// rather than in a module of their own, since every module the entry
// loads is paid at startup.

/** Options for `Pixels.count`. */
export interface PixelCountOptions {
  /**
   * The most each of red, green, and blue may differ from a color
   * and still count as it. Default 0, exact.
   */
  readonly tolerance?: number;
  /**
   * Count only the pixels this many from the image's edge, such as
   * a 4 px focus ring. Default all of them.
   */
  readonly band?: number;
}

/** One color and how much of the counted pixels it covers. */
export interface PixelShare {
  /** `rgb(r, g, b)`, or `rgba(r, g, b, a)` when not opaque. */
  readonly color: string;
  readonly count: number;
  /** `count` over the pixels counted, 0 to 1. */
  readonly share: number;
}

/** What `Pixels.count` found. */
export interface PixelCount {
  /** Pixels that match any of the colors. */
  readonly count: number;
  /** `count` over `total`, 0 to 1. */
  readonly share: number;
  /** Pixels counted: the whole image, or the band. */
  readonly total: number;
  /** Every color counted, commonest first. */
  readonly histogram: readonly PixelShare[];
  /** The commonest color, or undefined for an empty image. */
  readonly commonest: PixelShare | undefined;
}

/** The slice of a locator or page `pixels` shoots. */
export interface PixelsTarget {
  screenshot(): Promise<Uint8Array>;
}

/**
 * An image's pixels. `width` and `height` come from the PNG header, so
 * reading them decodes nothing; `rgba`, `at` and `count` decode once,
 * on first use.
 */
export interface Pixels extends DecodedImage {
  /**
   * The color at (`x`, `y`), as `rgb(r, g, b)`, or `rgba(r, g, b, a)`
   * when it isn't opaque. Throws outside the image.
   */
  at(x: number, y: number): string;
  /**
   * Counts the pixels that match any of `colors` (CSS color strings),
   * within `tolerance` on each of red, green and blue, with their
   * share and a histogram of every color, commonest first. `band`
   * counts only the pixels that many from the edge. Throws on a color
   * that doesn't parse.
   */
  count(
    colors: string | readonly string[],
    options?: PixelCountOptions,
  ): PixelCount;
}

function cssOf(r: number, g: number, b: number, a: number): string {
  return a === 255
    ? `rgb(${r}, ${g}, ${b})`
    : `rgba(${r}, ${g}, ${b}, ${Number((a / 255).toFixed(3))})`;
}

function pixelAt(image: DecodedImage, x: number, y: number): string {
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= image.width ||
    y >= image.height
  ) {
    throw new RangeError(
      `plautus: pixel (${x}, ${y}) is outside the ${image.width}x${image.height} image`,
    );
  }
  const at = (y * image.width + x) * 4;
  const { rgba } = image;
  return cssOf(
    rgba[at] ?? 0,
    rgba[at + 1] ?? 0,
    rgba[at + 2] ?? 0,
    rgba[at + 3] ?? 0,
  );
}

function countPixels(
  image: DecodedImage,
  colors: string | readonly string[],
  options: PixelCountOptions = {},
): PixelCount {
  const tolerance = options.tolerance ?? 0;
  const band = options.band ?? Number.POSITIVE_INFINITY;
  const targets = [colors].flat().map((color) => {
    const parsed = Bun.color(color, "[rgba]");
    if (!parsed) {
      throw new TypeError(`plautus: ${JSON.stringify(color)} isn't a color`);
    }
    return parsed;
  });
  const { width, height, rgba } = image;
  // Keyed by the four bytes as one number, since a string per pixel
  // costs a 1280 by 720 shot about 900,000 allocations.
  const counts = new Map<number, number>();
  let count = 0;
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (Math.min(x, y, width - 1 - x, height - 1 - y) >= band) continue;
      const at = (y * width + x) * 4;
      const r = rgba[at] ?? 0;
      const g = rgba[at + 1] ?? 0;
      const b = rgba[at + 2] ?? 0;
      const a = rgba[at + 3] ?? 0;
      total++;
      const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (
        targets.some(
          (target) =>
            Math.abs(r - target[0]) <= tolerance &&
            Math.abs(g - target[1]) <= tolerance &&
            Math.abs(b - target[2]) <= tolerance,
        )
      ) {
        count++;
      }
    }
  }
  const histogram = [...counts]
    .sort((left, right) => right[1] - left[1] || left[0] - right[0])
    .map(([key, n]): PixelShare => ({
      color: cssOf(
        key >>> 24,
        (key >>> 16) & 255,
        (key >>> 8) & 255,
        key & 255,
      ),
      count: n,
      share: n / total,
    }));
  return {
    count,
    share: total === 0 ? 0 : count / total,
    total,
    histogram,
    commonest: histogram[0],
  };
}

function lazyPixels(size: PngSize, decode: () => DecodedImage): Pixels {
  let image: DecodedImage | undefined;
  const read = (): DecodedImage => (image ??= decode());
  return {
    width: size.width,
    height: size.height,
    get rgba(): Uint8Array {
      return read().rgba;
    },
    at: (x, y) => pixelAt(read(), x, y),
    count: (colors, options) => countPixels(read(), colors, options),
  };
}

/**
 * Reads an image's pixels: a locator or page is screenshotted, PNG
 * bytes are read as they are, and a decoded image is wrapped. Colors
 * go in and come out as CSS strings, as `getComputedStyle` writes
 * them, so a pixel compares with a style the test read.
 *
 * ```ts
 * const search = await pixels(page.locator(".search"));
 * search.at(0, 0); // "rgb(255, 255, 255)"
 * search.count(focusColor, { tolerance: 2 }).count; // 0: no ring inside
 * ```
 */
export async function pixels(
  source: PixelsTarget | Uint8Array | DecodedImage,
): Promise<Pixels> {
  if (source instanceof Uint8Array) {
    return lazyPixels(pngSize(source), () => decodePng(source));
  }
  if ("screenshot" in source) {
    const png = await source.screenshot();
    return lazyPixels(pngSize(png), () => decodePng(png));
  }
  return lazyPixels(source, () => source);
}
