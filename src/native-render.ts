// Native ImageRenderer harness: a consumer's SwiftUI views at 2x,
// without a window and without a simulator. The runtime at
// `src/native/render.swift` reads a JSON manifest of rows and renders
// each over an opaque background; this module generates the
// `main.swift` that maps view type names to views, compiles it with
// the runtime and the consumer's Swift files once per source
// revision and compiler, and renders a batch of rows in one process.
// With no source given it compiles `src/native/views.swift`, five
// built-in views drawn as shapes only, which the tests use.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { buildCacheDir, buildOnceAsync } from "./build-cache.ts";
import { pngSize } from "./image.ts";

/** A built-in view the bundled `views.swift` defines. */
export type NativeViewName =
  "PaletteView" | "StripView" | "CardView" | "DetailView" | "ToastView";

/** The color scheme a native render uses. */
export type NativeTheme = "light" | "dark";

/** An opaque color, each channel 0 to 255. */
export type NativeRgb = readonly [number, number, number];

/** A width and a height, in points or pixels as the name says. */
export interface NativeSize {
  readonly width: number;
  readonly height: number;
}

/** One native row: a view in a theme, at a size, over a background. */
export interface NativeRow {
  /**
   * The SwiftUI view's type name, such as `CardView` or
   * `Previews.Card`. The generated main calls `CardView()`, so the
   * view initializes with no arguments.
   */
  readonly view: string;
  /** The color scheme SwiftUI renders the view in. */
  readonly theme: NativeTheme;
  /** The view's frame in points. Default `NATIVE_POINT_SIZE`. */
  readonly size?: NativeSize;
  /**
   * The opaque color behind the view. Default white in light and
   * black in dark.
   */
  readonly background?: NativeRgb;
}

/** Which Swift files the renderer compiles, and which views it names. */
export interface NativeSources {
  /**
   * The Swift file that defines the views. Default the bundled
   * `src/native/views.swift` and its five built-in views.
   */
  readonly source?: string;
  /** More Swift files the views need, compiled with `source`. */
  readonly sources?: readonly string[];
  /**
   * View type names the build can render besides the rows' own.
   * Name every view a suite renders to share one build among them.
   */
  readonly views?: readonly string[];
}

/** Options for building and rendering native rows. */
export interface NativeRenderOptions extends NativeSources {
  /** Directory renders write into. Default a fresh temp dir. */
  readonly outDir?: string;
  /**
   * Directory the renderer builds under, in a subdirectory named by
   * its inputs' hash. Default the per-user build cache.
   */
  readonly cacheDir?: string;
  /** Path to `swiftc`. Default the active developer toolchain's. */
  readonly swiftc?: string;
}

/** Options for a batch: the rows, rendered by one process. */
export interface NativeBatchOptions extends NativeRenderOptions {
  /** The rows to render. Default `nativeRows()`, the built-in ten. */
  readonly rows?: readonly NativeRow[];
}

/** What one native render wrote. */
export interface NativeRenderResult {
  /** The row's SwiftUI view type name. */
  readonly view: string;
  /** The color scheme the view rendered in. */
  readonly theme: NativeTheme;
  /** Path to the PNG the renderer wrote. */
  readonly file: string;
  /** The PNG bytes read back from `file`. */
  readonly png: Uint8Array;
  /** Pixel width, the row's points at 2x. */
  readonly width: number;
  /** Pixel height, the row's points at 2x. */
  readonly height: number;
}

/** One row as the renderer's JSON manifest carries it. */
export interface NativeManifestRow {
  /** The SwiftUI view type name the generated main constructs. */
  readonly view: string;
  /** The color scheme the view renders in. */
  readonly theme: NativeTheme;
  /** Points. */
  readonly width: number;
  /** Points. */
  readonly height: number;
  /** The row's background, or white in light and black in dark. */
  readonly background: NativeRgb;
  /** Absolute path the PNG is written to. */
  readonly out: string;
}

/** A Swift file's name and bytes, as the build key hashes them. */
export interface NativeKeySource {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/**
 * The five built-in views, in the web rows' order: shapes, a palette
 * and a gradient whose web twins plautus's own tests hold to them.
 */
export const NATIVE_VIEW_NAMES: readonly NativeViewName[] = [
  "PaletteView",
  "StripView",
  "CardView",
  "DetailView",
  "ToastView",
];

/** The two themes, light first, as the web rows pair them. */
export const NATIVE_THEMES: readonly NativeTheme[] = ["light", "dark"];

/** Device scale for every native render. */
export const NATIVE_SCALE: number = 2;

export const NATIVE_POINT_SIZE: Readonly<NativeSize> = {
  width: 200,
  height: 150,
};

export const NATIVE_PIXEL_SIZE: Readonly<NativeSize> = {
  width: NATIVE_POINT_SIZE.width * NATIVE_SCALE,
  height: NATIVE_POINT_SIZE.height * NATIVE_SCALE,
};

// A Swift type name, nested types dotted: the generated main pastes
// it as code, so nothing else may pass.
const SWIFT_TYPE = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;

/** All ten built-in rows, view-major, light before dark per view. */
export function nativeRows(): readonly NativeRow[] {
  const rows: NativeRow[] = [];
  for (const view of NATIVE_VIEW_NAMES) {
    for (const theme of NATIVE_THEMES) {
      rows.push({ view, theme });
    }
  }
  return rows;
}

// A row that names no frame takes the default, so every row has one.
export function nativeRowSize(row: NativeRow): NativeSize {
  return row.size ?? NATIVE_POINT_SIZE;
}

// The color behind a row: its own, else white in light, black in dark.
export function nativeBackground(row: NativeRow): NativeRgb {
  return row.background ?? (row.theme === "dark" ? [0, 0, 0] : [255, 255, 255]);
}

// A row at another size than the default adds it to the name, so two
// sizes of one view don't collide: `Badge.light.120x40.png`.
export function nativeFileName(row: NativeRow): string {
  const size = nativeRowSize(row);
  const suffix =
    size.width === NATIVE_POINT_SIZE.width &&
    size.height === NATIVE_POINT_SIZE.height
      ? ""
      : `.${size.width}x${size.height}`;
  return `${row.view}.${row.theme}${suffix}.png`;
}

export function nativeRendererSourcePath(): string {
  return join(import.meta.dir, "native", "render.swift");
}

export function nativeViewsSourcePath(): string {
  return join(import.meta.dir, "native", "views.swift");
}

function checkRow(row: NativeRow): void {
  const name = JSON.stringify(row.view);
  if (typeof row.view !== "string" || !SWIFT_TYPE.test(row.view)) {
    throw new Error(`plautus: native view ${name} is not a Swift type name`);
  }
  if (!NATIVE_THEMES.includes(row.theme)) {
    throw new Error(
      `plautus: native view ${name} has theme ${JSON.stringify(row.theme)}; use "light" or "dark"`,
    );
  }
  const size = nativeRowSize(row);
  for (const side of [size.width, size.height]) {
    if (!(side > 0) || !Number.isInteger(side * NATIVE_SCALE)) {
      throw new Error(
        `plautus: native view ${name} is ${size.width}x${size.height} pt; each side must be positive and whole at 2x`,
      );
    }
  }
  const background = nativeBackground(row);
  if (
    background.length !== 3 ||
    background.some((c) => !Number.isInteger(c) || c < 0 || c > 255)
  ) {
    throw new Error(
      `plautus: native view ${name} has background ${JSON.stringify(background)}; use three integers 0 to 255`,
    );
  }
}

/**
 * The JSON manifest one renderer process reads: one entry per row,
 * each writing `outDir/nativeFileName(row)`. Throws on a row that
 * isn't a Swift type name, a theme or size the renderer can't draw,
 * or two rows that would write one file.
 */
export function nativeManifest(
  rows: readonly NativeRow[],
  outDir: string,
): readonly NativeManifestRow[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    checkRow(row);
    const file = nativeFileName(row);
    if (seen.has(file)) {
      throw new Error(`plautus: two native rows write ${file}`);
    }
    seen.add(file);
    const size = nativeRowSize(row);
    return {
      view: row.view,
      theme: row.theme,
      width: size.width,
      height: size.height,
      background: nativeBackground(row),
      out: resolve(outDir, file),
    };
  });
}

// The `main.swift` that maps each view type name to its view and
// hands the map to the runtime's `plautusRun`, sorted so one set of
// views always generates the same file.
export function nativeMainSource(views: readonly string[]): string {
  const sorted = [...new Set(views)].sort();
  if (sorted.length === 0) {
    throw new Error("plautus: the native renderer needs at least one view");
  }
  for (const view of sorted) {
    if (!SWIFT_TYPE.test(view)) {
      throw new Error(
        `plautus: native view ${JSON.stringify(view)} is not a Swift type name`,
      );
    }
  }
  const cases = sorted.map(
    (view) => `    case "${view}": return AnyView(${view}())`,
  );
  return [
    "// Generated by plautus: renders these views from a JSON manifest.",
    "import SwiftUI",
    "",
    "@MainActor",
    "private func plautusView(_ name: String) -> AnyView? {",
    "    switch name {",
    ...cases,
    "    default: return nil",
    "    }",
    "}",
    "",
    "exit(MainActor.assumeIsolated { plautusRun(plautusView) })",
    "",
  ].join("\n");
}

// The view names one build covers: `views`, the rows' own, and with
// the bundled source, all five built-ins, so every built-in row
// shares one build. Without a source, a view that isn't built in
// throws before anything compiles.
export function nativeBuildViews(
  rows: readonly NativeRow[],
  options: NativeSources = {},
): readonly string[] {
  const views = new Set<string>(options.views ?? []);
  for (const row of rows) views.add(row.view);
  if (options.source === undefined) {
    const builtIn: readonly string[] = NATIVE_VIEW_NAMES;
    for (const view of views) {
      if (!builtIn.includes(view)) {
        throw new Error(
          `plautus: unknown native view ${JSON.stringify(view)}; the built-in views are ${NATIVE_VIEW_NAMES.join(", ")}, or pass \`source\``,
        );
      }
    }
    for (const view of NATIVE_VIEW_NAMES) views.add(view);
  }
  return [...views].sort();
}

// A consumer's files replace the built-in views rather than join
// them, so a consumer view named like a built-in one doesn't clash.
export function nativeSourceFiles(options: NativeSources = {}): string[] {
  const own =
    options.source === undefined
      ? [nativeViewsSourcePath()]
      : [options.source, ...(options.sources ?? [])];
  return [nativeRendererSourcePath(), ...own.map((path) => resolve(path))];
}

// The build's cache key: a hash of every Swift file (name and
// bytes, in compile order), the generated main, and the compiler's
// version, so an edited view, a new view list, or a new toolchain
// builds anew and a stale binary never renders.
export function nativeBuildKey(input: {
  readonly main: string;
  readonly sources: readonly NativeKeySource[];
  readonly swiftcVersion: string;
}): string {
  const hash = createHash("sha256");
  const field = (bytes: Uint8Array | string): void => {
    const data = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
    hash.update(`${data.length}:`);
    hash.update(data);
  };
  field("plautus-native-1");
  field(input.swiftcVersion);
  field(input.main);
  for (const source of input.sources) {
    field(source.name);
    field(source.bytes);
  }
  return hash.digest("hex").slice(0, 16);
}

// `/usr/bin/swiftc` is an xcrun shim that exists with no
// toolchain installed, and running it asks to install one, so
// a toolchain counts only when `xcode-select -p` names a
// developer directory and `xcrun` finds swiftc in it. Asked
// once per process, as is each compiler's version.
const toolchain: {
  swiftc: string | null | undefined;
  versions: Map<string, string>;
} = { swiftc: undefined, versions: new Map() };

function findSwiftc(): string | null {
  if (toolchain.swiftc !== undefined) return toolchain.swiftc;
  toolchain.swiftc = null;
  if (process.platform !== "darwin") return null;
  const developer = Bun.spawnSync(["xcode-select", "-p"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  if (developer.exitCode !== 0) return null;
  const found = Bun.spawnSync(["xcrun", "--find", "swiftc"], {
    stderr: "ignore",
  });
  const path = found.stdout.toString().trim();
  // Run it through the shim when there is one: the shim sets the
  // SDK, and the toolchain's own binary can't find the standard
  // library without it.
  if (found.exitCode === 0 && path !== "" && existsSync(path))
    toolchain.swiftc = Bun.which("swiftc") ?? path;
  return toolchain.swiftc;
}

function resolveSwiftc(override: string | undefined): string {
  if (override !== undefined) return override;
  const found = findSwiftc();
  if (found === null)
    throw new Error(
      "plautus: no Swift toolchain (install the Xcode command line tools)",
    );
  return found;
}

function swiftcVersion(swiftc: string): string {
  const known = toolchain.versions.get(swiftc);
  if (known !== undefined) return known;
  const result = Bun.spawnSync([swiftc, "--version"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const version = result.stdout.toString() + result.stderr.toString();
  if (result.exitCode !== 0) {
    throw new Error(
      `plautus: ${swiftc} --version failed (${result.exitCode}): ${version.slice(0, 400)}`,
    );
  }
  toolchain.versions.set(swiftc, version.trim());
  return version.trim();
}

/**
 * Whether this host can build and run the native
 * renderer: macOS with a Swift toolchain installed. Off
 * macOS or without one the native suite skips, as the
 * browser suites skip without a browser.
 */
export function nativeRendererAvailable(): boolean {
  return findSwiftc() !== null;
}

interface RunResult {
  readonly code: number;
  readonly output: string;
}

async function run(
  command: readonly string[],
  stdin?: string,
): Promise<RunResult> {
  const proc = Bun.spawn([...command], {
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, output: stdout + stderr };
}

function readSources(files: readonly string[]): NativeKeySource[] {
  return files.map((file) => {
    if (!existsSync(file)) {
      throw new Error(`plautus: no Swift source at ${file}`);
    }
    return { name: basename(file), bytes: readFileSync(file) };
  });
}

/**
 * Builds the renderer for `views` (default the built-ins, or the
 * named `views` with a consumer source) into a cache directory
 * named by a hash of every Swift file and the compiler's version, or
 * reuses the build an earlier call left there, and returns the
 * binary's path.
 */
export async function ensureNativeRenderer(
  options: NativeSources &
    Pick<NativeRenderOptions, "cacheDir" | "swiftc"> = {},
): Promise<string> {
  const views = nativeBuildViews([], options);
  if (views.length === 0) {
    throw new Error(
      "plautus: name the views to build with `views`, or render rows",
    );
  }
  const main = nativeMainSource(views);
  const files = nativeSourceFiles(options);
  const sources = readSources(files);
  const swiftc = resolveSwiftc(options.swiftc);
  const key = nativeBuildKey({
    main,
    sources,
    swiftcVersion: swiftcVersion(swiftc),
  });
  const cacheDir =
    options.cacheDir === undefined
      ? buildCacheDir(`native-${key}`)
      : join(options.cacheDir, `native-${key}`);
  const binary = join(cacheDir, "plautus-native-render");
  if (existsSync(binary)) return binary;
  let failure = "";
  const built = await buildOnceAsync(binary, async (temporary) => {
    // The generated main sits beside the temporary binary, so it
    // goes when the build's directory does.
    const mainPath = join(dirname(temporary), "main.swift");
    writeFileSync(mainPath, main);
    const result = await run([
      swiftc,
      "-module-cache-path",
      buildCacheDir("swift-module-cache"),
      mainPath,
      ...files,
      "-framework",
      "SwiftUI",
      "-framework",
      "CoreGraphics",
      "-framework",
      "ImageIO",
      "-o",
      temporary,
    ]);
    if (result.code !== 0)
      failure = `plautus: swiftc failed (${result.code}): ${result.output.slice(0, 1200)}`;
    return result.code === 0;
  });
  if (!built)
    throw new Error(
      failure || "plautus: swiftc reported success without a binary",
    );
  return binary;
}

/**
 * Renders `options.rows` (default the built-in ten) in one renderer
 * process from one JSON manifest, into a fresh temp directory or
 * `options.outDir`, and reads each PNG back, in row order. Throws on
 * a row the manifest refuses, a failed render, or a PNG that isn't
 * the row's points at 2x.
 */
export async function renderNativeRows(
  options: NativeBatchOptions = {},
): Promise<readonly NativeRenderResult[]> {
  const rows = options.rows ?? nativeRows();
  if (rows.length === 0) return [];
  const outDir =
    options.outDir ?? mkdtempSync(join(tmpdir(), "plautus-native-"));
  mkdirSync(outDir, { recursive: true });
  const manifest = nativeManifest(rows, outDir);
  const binary = await ensureNativeRenderer({
    ...options,
    views: nativeBuildViews(rows, options),
  });
  const result = await run([binary, "-"], JSON.stringify(manifest));
  if (result.code !== 0) {
    throw new Error(
      `plautus: native render of ${rows.length} row(s) failed (${result.code}): ${result.output.slice(0, 1200)}`,
    );
  }
  return manifest.map((entry) => {
    const name = basename(entry.out);
    const png = new Uint8Array(readFileSync(entry.out));
    const size = pngSize(png);
    const width = entry.width * NATIVE_SCALE;
    const height = entry.height * NATIVE_SCALE;
    if (size.width !== width || size.height !== height) {
      throw new Error(
        `plautus: native render of ${name} is ${size.width}x${size.height}, expected ${width}x${height}`,
      );
    }
    return {
      view: entry.view,
      theme: entry.theme,
      file: entry.out,
      png,
      width: size.width,
      height: size.height,
    };
  });
}

/**
 * Renders one row, as a batch of one, to a PNG in a fresh
 * temp directory or `options.outDir`, and reads the bytes back.
 */
export async function renderNativeRow(
  row: NativeRow,
  options: NativeRenderOptions = {},
): Promise<NativeRenderResult> {
  const [result] = await renderNativeRows({ ...options, rows: [row] });
  if (result === undefined) {
    throw new Error(`plautus: native render of ${row.view} wrote nothing`);
  }
  return result;
}
