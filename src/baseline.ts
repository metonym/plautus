// Named baselines on disk: where a matcher's stored expectation
// lives, when it is written, and where a failure's artifact goes.
// A baseline sits beside its test file, under
// `__plautus__/<test file>/<name>.<variant><extension>`, so it is
// committed
// with the test. An image or layout baseline's variant is the browser
// and the platform, `chromium-darwin`, since fonts rasterize and
// measure differently on each; an aria baseline has none. An artifact
// goes under
// `.plautus/artifacts/<test file>/` in the same directory, so a
// diff sheet lands beside the baseline it explains and its path
// doesn't depend on where `bun test` was started. A CI upload
// globs `**/.plautus/artifacts/**`.

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import { processEnv } from "./env.ts";
import { PlautusError } from "./errors.ts";
import { type Failure, messagePaint } from "./message.ts";

/** Where a named baseline lives and when it is written. */
export interface BaselineOptions {
  /**
   * The test file the baseline sits beside.
   * Default: the running test's file, as `bun test` reports it,
   * else `Bun.main`.
   */
  readonly testFile?: string;
  /**
   * Rewrite the baseline from the received value and pass.
   * Default: `PLAUTUS_UPDATE=1` in the environment.
   */
  readonly update?: boolean;
  /**
   * A missing baseline is written and passes (`"write"`), or fails
   * naming its path (`"fail"`). Default `"fail"` when `CI` is set,
   * else `"write"`, so CI never passes on an expectation it just made.
   */
  readonly missing?: "write" | "fail";
  /**
   * What the baseline's file name is kept apart by, as
   * `home.chromium-darwin.png`. Default: the browser
   * (`STATIUS_BROWSER`, else `chromium`) and `process.platform` for an
   * image or a layout, the browser alone for a sweep, none for an aria
   * template. `""` shares one baseline everywhere.
   */
  readonly variant?: string;
}

const BASELINE_KINDS: {
  readonly image: { readonly baseline: ".png"; readonly artifact: ".diff.png" };
  readonly layout: {
    readonly baseline: ".layout.json";
    readonly artifact: ".received.layout.json";
  };
  readonly aria: {
    readonly baseline: ".aria.yml";
    readonly artifact: ".received.aria.yml";
  };
  readonly sweep: {
    readonly baseline: ".sweep.json";
    readonly artifact: ".received.sweep.json";
  };
} = {
  image: { baseline: ".png", artifact: ".diff.png" },
  layout: { baseline: ".layout.json", artifact: ".received.layout.json" },
  aria: { baseline: ".aria.yml", artifact: ".received.aria.yml" },
  sweep: { baseline: ".sweep.json", artifact: ".received.sweep.json" },
};

type BaselineKind = keyof typeof BASELINE_KINDS;

/** A baseline's path and the path its failure artifact takes. */
interface BaselinePaths {
  readonly baseline: string;
  readonly artifact: string;
}

/** What settling a named baseline did. */
export type BaselineState =
  | {
      readonly status: "written";
      readonly name: string;
      readonly path: string;
      readonly reason: "missing" | "update";
    }
  | { readonly status: "missing"; readonly name: string; readonly path: string }
  | {
      readonly status: "stored";
      readonly name: string;
      readonly path: string;
      readonly artifactPath: string;
      readonly bytes: Uint8Array;
    };

// One path segment: no separators and no leading dot, so a name can't
// climb out of the baseline directory or hide as a dotfile.
const NAME = /^[\w-][\w.-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function truthy(value: string | undefined): boolean {
  return (
    value !== undefined && value !== "" && value !== "0" && value !== "false"
  );
}

// `PLAUTUS_UPDATE=1` rewrites, and `CI` makes a missing baseline fail.
// compat: `bun test -u` isn't read, since as of Bun 1.5.0 the flag
// never reaches the test process's `process.argv`.
export function baselineMode(
  env: Readonly<Record<string, string | undefined>>,
  options: BaselineOptions = {},
): { readonly update: boolean; readonly missing: "write" | "fail" } {
  return {
    update: options.update ?? truthy(env["PLAUTUS_UPDATE"]),
    missing: options.missing ?? (truthy(env["CI"]) ? "fail" : "write"),
  };
}

// Pixels and rects differ by browser and platform, so their
// baselines name both; a sweep's findings differ only by browser,
// and an aria template by neither.
export function defaultVariant(
  kind: BaselineKind,
  env: Readonly<Record<string, string | undefined>>,
  platform: string = process.platform,
): string {
  if (kind === "aria") return "";
  const browser = env["STATIUS_BROWSER"] === "webkit" ? "webkit" : "chromium";
  // A sweep holds findings by element and kind, not pixels, so one
  // baseline serves every platform a browser runs on.
  if (kind === "sweep") return browser;
  return `${browser}-${platform}`;
}

// Shared with the native compare, so every failure artifact lands
// beside its test under one layout a CI upload can glob.
export function artifactPath(
  testFile: string,
  name: string,
  extension: string,
): string {
  return join(
    dirname(testFile),
    ".plautus",
    "artifacts",
    basename(testFile),
    `${name}${extension}`,
  );
}

export function baselinePaths(
  testFile: string,
  name: string,
  kind: BaselineKind,
  variant = "",
): BaselinePaths {
  const bad = !NAME.test(name)
    ? ["name", name]
    : variant !== "" && !NAME.test(variant)
      ? ["variant", variant]
      : undefined;
  if (bad) {
    throw new Error(
      `plautus: baseline ${bad[0]} ${JSON.stringify(bad[1])} must be one path segment of letters, digits, ".", "_" or "-"`,
    );
  }
  const stem = variant ? `${name}.${variant}` : name;
  const dir = dirname(testFile);
  const file = basename(testFile);
  const extensions = BASELINE_KINDS[kind];
  return {
    baseline: join(dir, "__plautus__", file, `${stem}${extensions.baseline}`),
    artifact: artifactPath(testFile, stem, extensions.artifact),
  };
}

// Read from bun:test rather than statius's `test.info()`, so a suite
// on bun:test alone names its baselines too; the title is the describe
// titles and the test's joined by a space, and both are undefined
// outside a test.
interface RunningTest {
  readonly title: string | undefined;
  readonly file: string | undefined;
}

interface TestRuntime {
  readonly expect: {
    getState(): { currentTestName?: string; testPath?: string };
  };
  readonly onTestFinished: (fn: () => void) => void;
}

function isTestRuntime(value: unknown): value is TestRuntime {
  if (!isRecord(value) || typeof value["onTestFinished"] !== "function") {
    return false;
  }
  const expect = value["expect"];
  return (
    typeof expect === "function" &&
    typeof Reflect.get(expect, "getState") === "function"
  );
}

// bun:test loads at the first baseline call, not on import, so
// importing plautus loads no more than it did; outside `bun test` its
// state names no test.
function loadTestRuntime(): TestRuntime | undefined {
  try {
    const runtime: unknown = import.meta.require("bun:test");
    return isTestRuntime(runtime) ? runtime : undefined;
  } catch {
    return undefined;
  }
}

function readRunningTest(runtime: TestRuntime | undefined): RunningTest {
  const state = runtime?.expect.getState();
  return { title: state?.currentTestName, file: state?.testPath };
}

// Leaves room for the variant and the longest extension in a 255-byte
// file name, since a longer one fails to write, and keeps a name short
// enough to read in a diff.
const SLUG_MAX = 100;

// "Checkout as a guest: pays" -> "checkout-as-a-guest-pays". Lowercase,
// since macOS and Windows fold case and two titles that differ only in
// case would share a file there alone; accents drop to their letter;
// anything else is a hyphen, so no dot splits the variant off early.
// A title past SLUG_MAX keeps its start and a hash of the whole.
export function toBaselineSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= SLUG_MAX) return slug;
  const hash = Bun.hash.crc32(title).toString(16).padStart(8, "0");
  return `${slug.slice(0, SLUG_MAX - 9).replace(/-+$/, "")}-${hash}`;
}

type BaselineCall = "toMatchBaseline" | "sweep";

const NAMED_EXAMPLE: Record<BaselineCall, string> = {
  toMatchBaseline: 'toMatchBaseline("saved")',
  sweep: 'sweep(page, { name: "saved", variants })',
};

// Kept per baseline file, since only titles in one file can share a
// baseline: the titles whose tests finished, the one that finished
// last, and the calls each running test has named after its title.
interface TitleRuns {
  readonly finished: Set<string>;
  last: string | undefined;
  readonly running: Map<string, Set<BaselineCall>>;
}

const titleRunsByFile = new Map<string, TitleRuns>();

function usage(message: string): PlautusError {
  return new PlautusError("PL_USAGE", `plautus: ${message}`);
}

// A test's first unnamed call of each kind takes the title's slug; a
// second in the same run would hold two states to one file, so it
// fails asking for a name rather than counting, since a count shifts
// every later baseline when a call is added above it. A run ends at
// `onTestFinished`, so a retry or a repeat, which bun runs right
// after, starts clean; a title that finished before another test ran
// is a second test with the same title, and fails. Two such tests
// side by side, with no unnamed call between, read as one test
// repeated and share a baseline.
export function claimTestName(
  call: BaselineCall,
  running: RunningTest,
  file: string,
  onFinished: ((fn: () => void) => void) | undefined,
  runsByFile: Map<string, TitleRuns> = titleRunsByFile,
): string {
  const example = NAMED_EXAMPLE[call];
  const { title } = running;
  if (title === undefined) {
    throw usage(
      `${call} runs outside a test, or after an await in a concurrent one, which bun:test doesn't name, so there's no test title to name its baseline after; pass a name, as ${example}`,
    );
  }
  const slug = toBaselineSlug(title);
  if (slug === "") {
    throw usage(
      `the test title ${JSON.stringify(title)} has no letter or digit to name a baseline after; pass a name, as ${example}`,
    );
  }
  const runs = runsByFile.get(file) ?? {
    finished: new Set<string>(),
    last: undefined,
    running: new Map<string, Set<BaselineCall>>(),
  };
  runsByFile.set(file, runs);
  const calls = runs.running.get(title);
  if (calls === undefined) {
    if (runs.finished.has(title) && runs.last !== title) {
      throw usage(
        `two tests in ${basename(file)} are titled ${JSON.stringify(title)}, so both would hold the baseline ${JSON.stringify(slug)}; retitle one, or pass a name, as ${example}`,
      );
    }
    // Without the end of the run the next retry would read as a second
    // call, so a call that can't learn it, as in a hook, isn't tracked.
    if (onFinished === undefined) return slug;
    try {
      onFinished(() => {
        runs.running.delete(title);
        runs.finished.add(title);
        runs.last = title;
      });
    } catch {
      return slug;
    }
    runs.running.set(title, new Set([call]));
    return slug;
  }
  if (calls.has(call)) {
    throw usage(
      `this test already holds a baseline named ${JSON.stringify(slug)} after its title; name each one after the first, as ${example}`,
    );
  }
  calls.add(call);
  return slug;
}

// An explicit name wins; without one, the running test's title names
// the baseline. The file is the option's, else the running test's,
// which is `Bun.main` under `bun test`, else `Bun.main`.
export function resolveBaseline(
  call: BaselineCall,
  name: string | undefined,
  testFile: string | undefined,
): { readonly name: string; readonly testFile: string } {
  if (name !== undefined && testFile !== undefined) {
    return { name, testFile };
  }
  const runtime = loadTestRuntime();
  const running = readRunningTest(runtime);
  const file = testFile ?? running.file ?? Bun.main;
  if (name !== undefined) return { name, testFile: file };
  return {
    name: claimTestName(call, running, file, runtime?.onTestFinished),
    testFile: file,
  };
}

// A private temporary name in a fresh directory beside the target,
// then a rename into place: a rename is atomic, so a reader sees the
// old file or the new one, never half of one.
export function writeFileAtomic(target: string, bytes: Uint8Array): void {
  mkdirSync(dirname(target), { recursive: true });
  const dir = mkdtempSync(join(dirname(target), ".plautus-"));
  try {
    const temporary = join(dir, basename(target));
    writeFileSync(temporary, bytes);
    renameSync(temporary, target);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readIfPresent(path: string): Uint8Array | undefined {
  try {
    return new Uint8Array(readFileSync(path));
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") return undefined;
    throw error;
  }
}

// A seam, so a test reads the lines a written baseline prints and its
// own run stays quiet; clearing `shown` prints a header again.
export const notices: {
  write: (text: string) => void;
  readonly shown: Set<"new" | "updated">;
} = {
  write: (text) => {
    process.stderr.write(text);
  },
  shown: new Set(),
};

// A matcher that writes a baseline still passes, so without a line a
// first run that wrote every baseline would look like one that held
// them all. The advice prints once a process, above its first line.
function noteWritten(
  kind: "new" | "updated",
  path: string,
  detail?: string,
): void {
  const paint = messagePaint(process.stderr);
  if (!notices.shown.has(kind)) {
    notices.shown.add(kind);
    notices.write(
      `${paint.dim(
        kind === "new"
          ? "plautus · new baselines; commit __plautus__/, since CI never writes one"
          : "plautus · updated baselines; review the diff before you commit",
      )}\n`,
    );
  }
  const mark = kind === "new" ? paint.good("+") : paint.warn("~");
  const after = detail === undefined ? "" : `  ${paint.dim(detail)}`;
  notices.write(`  ${mark} ${shownPath(path)}${after}\n`);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
}

// Update mode reads first and rewrites only what changed, so a
// baseline that held stays as it was and isn't named; a corrupt one
// differs, so it's always replaced. A missing one is written unless the
// missing mode is "fail". `describe` says what changed, for the line.
export function settleBaseline(
  name: string,
  kind: BaselineKind,
  received: Uint8Array,
  options: BaselineOptions = {},
  describe?: (previous: Uint8Array) => string | undefined,
): BaselineState {
  const env = processEnv();
  const paths = baselinePaths(
    options.testFile ?? Bun.main,
    name,
    kind,
    options.variant ?? defaultVariant(kind, env),
  );
  const mode = baselineMode(env, options);
  const stored = readIfPresent(paths.baseline);
  if (mode.update && (stored === undefined || !sameBytes(stored, received))) {
    let detail: string | undefined;
    try {
      detail = stored && describe ? describe(stored) : undefined;
    } catch {
      detail = "unreadable before";
    }
    writeFileAtomic(paths.baseline, received);
    noteWritten(
      stored === undefined ? "new" : "updated",
      paths.baseline,
      detail,
    );
    return { status: "written", name, path: paths.baseline, reason: "update" };
  }
  if (stored === undefined) {
    if (mode.missing === "fail") {
      return { status: "missing", name, path: paths.baseline };
    }
    writeFileAtomic(paths.baseline, received);
    noteWritten("new", paths.baseline);
    return { status: "written", name, path: paths.baseline, reason: "missing" };
  }
  return {
    status: "stored",
    name,
    path: paths.baseline,
    artifactPath: paths.artifact,
    bytes: stored,
  };
}

// From the working directory when it's inside it, since an absolute
// temporary path wraps a terminal line.
export function shownPath(path: string, cwd: string = process.cwd()): string {
  const from = relative(cwd, path);
  return from && !from.startsWith("..") && !from.startsWith("/") ? from : path;
}

// A baseline written or missing settles the matcher: written passes,
// so its message shows only under `.not`; missing fails naming the
// file CI needed.
export function baselineFailure(
  state: Exclude<BaselineState, { status: "stored" }>,
): Failure {
  if (state.status === "missing") {
    return {
      verdict: `No baseline for ${state.name}`,
      qualifier: "CI never writes one",
      body: [`  ${shownPath(state.path)}`],
      footer: "run the test locally, or with PLAUTUS_UPDATE=1, then commit it",
    };
  }
  return {
    mark: "pass",
    verdict: `${state.reason === "update" ? "Updated" : "Wrote"} baseline ${state.name}`,
    body: [`  ${shownPath(state.path)}`],
  };
}

export const ACCEPT = "PLAUTUS_UPDATE=1 to accept";
