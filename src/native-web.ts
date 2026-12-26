// Native against web: shoot a view's web twin at 2x, render the
// SwiftUI view at the same size in points, and compare the two with
// `compareImages`. `compareNativeWeb` returns the report;
// `toMatchNative` is its matcher for `expect.extend`. A failure
// writes the web shot, the native render, and the diff sheet under
// `.plautus/artifacts/<test file>/`, beside the test, as a failing
// named baseline does.

import { basename, dirname } from "node:path";

import { artifactPath, shownPath, writeFileAtomic } from "./baseline.ts";
import {
  compareImages,
  type ImageDiffReport,
  type ImageMatchOptions,
} from "./image.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import { type Failure, failureMessage, percent } from "./message.ts";
import {
  NATIVE_SCALE,
  nativeBackground,
  type NativeRenderOptions,
  type NativeRenderResult,
  type NativeRow,
  nativeRowSize,
  type NativeSize,
  renderNativeRow,
} from "./native-render.ts";

/** The element a web twin is shot from: a statius or Playwright locator. */
export interface NativeTwinLocator {
  boundingBox(): Promise<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null>;
  screenshot(): Promise<Uint8Array>;
}

/** The page a web twin is on: a statius or Playwright page. */
export interface NativeWebPage {
  locator(selector: string): NativeTwinLocator;
  /** Asked once, for `devicePixelRatio`. */
  evaluate(fn: () => number): Promise<number>;
}

/** Options for comparing a native view against its web twin. */
export interface NativeWebOptions
  extends
    Omit<ImageMatchOptions, "background" | "diffPath">,
    NativeRenderOptions {
  /**
   * The web twin: a selector or a locator.
   * Default `[data-plautus="<view>"]`.
   */
  readonly twin?: string | NativeTwinLocator;
  /**
   * A render of the row made earlier, such as by one
   * `renderNativeRows` batch for a whole suite. Default: render the
   * row now.
   */
  readonly native?: NativeRenderResult;
  /**
   * The test file artifacts sit beside. Default `Bun.main`, the file
   * `bun test` is running.
   */
  readonly testFile?: string;
}

/** What comparing a native view against its web twin found. */
export interface NativeWebReport extends ImageDiffReport {
  /** The row's SwiftUI view type name. */
  readonly view: string;
  /** The row's color scheme, which the native render used. */
  readonly theme: NativeRow["theme"];
  /** The native view's size in points. */
  readonly points: NativeSize;
  /** The twin's CSS size, which should be the view's points. */
  readonly twinSize: NativeSize;
  /** The web shot, the received side. */
  readonly webPng: Uint8Array;
  /** The native render, the expected side. */
  readonly nativePng: Uint8Array;
  /** Where the native render is: the artifact on failure, else its file. */
  readonly nativePath: string;
  /** Where the web shot was written; set on failure. */
  readonly webPath?: string;
  /** The differing share, in percent, the compare passed at. */
  readonly maxDiffsPercent: number;
}

// Differing share percent a native against web compare still passes
// at, by default: 0.25. Shape twins of the built-in views measure
// under 0.05% at 2x in Chromium and WebKit, and a 4 px padding drift
// on any side of any of them measures 0.47% or more, so the default
// sits between the two, well under `PARITY_MAX_DIFFS_PERCENT` (3),
// which most such drifts pass. Text differs by glyph rasterization:
// mask it or raise `maxDiffsPercent` for a view with text.
export const NATIVE_WEB_MAX_DIFFS_PERCENT = 0.25;

function isLocator(value: unknown): value is NativeTwinLocator {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "screenshot") === "function" &&
    typeof Reflect.get(value, "boundingBox") === "function"
  );
}

function twinLabel(twin: string | NativeTwinLocator): string {
  return typeof twin === "string" ? twin : "the twin locator";
}

// A page the compare can't use throws, as a function should, and
// carries the verdict and the fix the matcher prints in its place.
class NativeWebUsageError extends Error {
  readonly failure: Failure;
  constructor(message: string, failure: Failure) {
    super(message);
    this.failure = failure;
  }
}

/**
 * Shoots the web twin of `row` on `page` and compares it with the native
 * render of the row: the twin is the received image, the native render the
 * expected, both composited over the row's background with
 * `compareImages`' tolerance, passing at 0.25% differing unless
 * `maxDiffsPercent` says. The page must be at device scale 2
 * (`test.use({ deviceScaleFactor: 2 })`), so one CSS pixel is one point at
 * 2x, as the native render is. A failing compare writes
 * `<view>.<theme>.web.png`, `.native.png`, and `.diff.png` under
 * `.plautus/artifacts/<test file>/`. Throws when the page isn't at 2x or
 * the twin isn't on it.
 */
export async function compareNativeWeb(
  page: NativeWebPage,
  row: NativeRow,
  options: NativeWebOptions = {},
): Promise<NativeWebReport> {
  const scale = await page.evaluate(() => window.devicePixelRatio);
  if (scale !== NATIVE_SCALE) {
    throw new NativeWebUsageError(
      `plautus: the page is at device scale ${scale}; native renders at ${NATIVE_SCALE}x, so open it with test.use({ deviceScaleFactor: ${NATIVE_SCALE} })`,
      {
        verdict: `Page is at device scale ${scale}; SwiftUI renders at ${NATIVE_SCALE}`,
        footer: `test.use({ deviceScaleFactor: ${NATIVE_SCALE} }) before the page opens`,
      },
    );
  }
  const twin = options.twin ?? `[data-plautus="${row.view}"]`;
  const locator = isLocator(twin) ? twin : page.locator(twin);
  const box = await locator.boundingBox();
  if (box === null) {
    throw new NativeWebUsageError(
      `plautus: no visible web twin for ${row.view} at ${twinLabel(twin)}`,
      {
        verdict: `No visible web twin for ${row.view}`,
        qualifier: `at ${twinLabel(twin)}`,
        footer: `mark it data-plautus="${row.view}", or pass twin`,
      },
    );
  }
  const webPng = new Uint8Array(await locator.screenshot());
  const native = options.native ?? (await renderNativeRow(row, options));
  if (native.view !== row.view || native.theme !== row.theme) {
    throw new NativeWebUsageError(
      `plautus: the native render given is ${native.view} ${native.theme}, not ${row.view} ${row.theme}`,
      {
        verdict: `Native render is ${native.view} ${native.theme}, not ${row.view} ${row.theme}`,
        footer: "pass the render of this row as native",
      },
    );
  }
  const maxDiffsPercent =
    options.maxDiffsPercent ?? NATIVE_WEB_MAX_DIFFS_PERCENT;
  const compare: ImageMatchOptions = {
    ...(options.tolerance === undefined
      ? {}
      : { tolerance: options.tolerance }),
    ...(options.mask === undefined ? {} : { mask: options.mask }),
    ...(options.trim === undefined ? {} : { trim: options.trim }),
    maxDiffsPercent,
    ...(options.sizes === undefined ? {} : { sizes: options.sizes }),
    background: nativeBackground(row),
  };
  const shared = {
    view: row.view,
    theme: row.theme,
    points: nativeRowSize(row),
    twinSize: { width: box.width, height: box.height },
    webPng,
    nativePng: native.png,
    maxDiffsPercent,
  };
  const report = compareImages(webPng, native.png, compare);
  if (report.pass) return { ...report, ...shared, nativePath: native.file };
  // A failure keeps all three images beside the test, so the paths
  // in the message still open after the temp render is gone.
  const testFile = options.testFile ?? Bun.main;
  const base = `${row.view}.${row.theme}`;
  const webPath = artifactPath(testFile, base, ".web.png");
  const nativePath = artifactPath(testFile, base, ".native.png");
  const diffPath = artifactPath(testFile, base, ".diff.png");
  writeFileAtomic(webPath, webPng);
  writeFileAtomic(nativePath, native.png);
  const sheet = compareImages(webPng, native.png, { ...compare, diffPath });
  return { ...sheet, ...shared, nativePath, webPath };
}

// The sheet is what to open; the two shots beside it are named by file
// alone, since they share its directory.
function artifactLines(report: NativeWebReport): string[] {
  const { diffPath, webPath, nativePath } = report;
  if (diffPath === undefined) return [];
  const sheet = `see ${shownPath(diffPath)}`;
  const together =
    webPath !== undefined &&
    dirname(webPath) === dirname(diffPath) &&
    dirname(nativePath) === dirname(diffPath);
  if (together) {
    return [
      sheet,
      `beside it, ${basename(webPath)} and ${basename(nativePath)}`,
    ];
  }
  const web = webPath === undefined ? [] : [`web ${shownPath(webPath)}`];
  return [sheet, ...web, `native ${shownPath(nativePath)}`];
}

const size = (width: number, height: number): string => `${width} × ${height}`;

function nativeWebFailure(report: NativeWebReport): Failure {
  const name = `${report.view} ${report.theme}`;
  const allowed = `${percent(report.maxDiffsPercent)} allowed`;
  if (report.pass) {
    return {
      mark: "pass",
      verdict: `${name} matches SwiftUI`,
      qualifier: `${percent(report.share)} of pixels differ, ${allowed}`,
    };
  }
  const footer = artifactLines(report);
  if (report.sizeMismatch) {
    return {
      verdict: `${name}: web is ${size(report.actualWidth, report.actualHeight)} px, SwiftUI ${size(report.expectedWidth, report.expectedHeight)}`,
      qualifier: `twin ${size(report.twinSize.width, report.twinSize.height)} CSS px, view ${size(report.points.width, report.points.height)} pt`,
      footer,
    };
  }
  return {
    verdict: `${name}: ${percent(report.share)} of pixels differ from SwiftUI`,
    qualifier: allowed,
    footer,
  };
}

// The report as a matcher message: the verdict, then the diff sheet and
// the two shots beside it. Without a `hint`, the message starts at
// the verdict.
function nativeWebMessage(report: NativeWebReport, hint?: string): string {
  const text = failureMessage(hint ?? "", nativeWebFailure(report));
  return hint === undefined ? text.slice(1) : text;
}

function isPage(value: unknown): value is NativeWebPage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "locator") === "function" &&
    typeof Reflect.get(value, "evaluate") === "function"
  );
}

// `toMatchNative`: shoots and renders, so its own name says it does I/O.
async function matchNative(
  this: ExpectMatcherState,
  received: unknown,
  row: NativeRow,
  options: NativeWebOptions = {},
): Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint("toMatchNative", "page", "row", {
    isNot: this.isNot,
  });
  // `.not` turns a pass into a failure, so this reports one there.
  const failure = (failed: Failure): MatcherReturnType => ({
    pass: this.isNot,
    name: "toMatchNative",
    actual: received,
    expected: row,
    message: () => failureMessage(hint, failed),
  });
  if (!isPage(received)) {
    return failure({
      verdict: "Received isn't a page",
      footer: "expect(page).toMatchNative(row), with the web twin on the page",
    });
  }
  let report: NativeWebReport;
  try {
    report = await compareNativeWeb(received, row, options);
  } catch (error) {
    if (error instanceof NativeWebUsageError) return failure(error.failure);
    const reason = error instanceof Error ? error.message : String(error);
    return failure({
      verdict: `Couldn't compare ${row.view} ${row.theme} with SwiftUI`,
      body: reason
        .replace(/^plautus: /, "")
        .split("\n")
        .map((line) => `  ${line}`),
    });
  }
  return {
    pass: report.pass,
    name: "toMatchNative",
    actual: report,
    expected: row,
    message: () => nativeWebMessage(report, hint),
  };
}

// native.ts re-exports these as `nativeMatchers`, since the root
// leaves the native harness out so a web suite never loads it.
export const nativeWebMatchers: {
  /**
   * Holds a page's web twin of a native row to the row's SwiftUI render,
   * as `compareNativeWeb` does, and fails with the differing share and
   * the diff sheet's path.
   *
   * ```ts
   * await expect(page).toMatchNative({ view: "CardView", theme: "dark" });
   * ```
   */
  readonly toMatchNative: typeof matchNative;
} = { toMatchNative: matchNative };
