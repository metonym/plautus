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
import { type Failure, messagePaint } from "./message.ts";

/** A stored expectation named instead of passed inline. */
export interface NamedBaseline {
  readonly name: string;
}

/** Where a named baseline lives and when it is written. */
export interface BaselineOptions {
  /**
   * The test file the baseline sits beside.
   * Default `Bun.main`, the file `bun test` is running.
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

export type BaselineKind = keyof typeof BASELINE_KINDS;

/** A baseline's path and the path its failure artifact takes. */
export interface BaselinePaths {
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

// A layout snapshot has `nodes`, so a `{ name }` beside them would
// still be a snapshot, not a name.
export function isNamedBaseline(value: unknown): value is NamedBaseline {
  return (
    isRecord(value) &&
    typeof value["name"] === "string" &&
    !Array.isArray(value["nodes"])
  );
}

function truthy(value: string | undefined): boolean {
  return (
    value !== undefined && value !== "" && value !== "0" && value !== "false"
  );
}

// `PLAUTUS_UPDATE=1` rewrites, and `CI` makes a missing baseline fail.
// compat: `bun test -u` isn't read, since as of Bun 1.4.6 the flag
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

/**
 * The variant a baseline of this kind takes when the options name none:
 * the browser and the platform for pixels and rects, which differ on
 * each, the browser alone for a sweep's findings, and none for an
 * aria template.
 */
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

/** The baseline and artifact paths for a name beside a test file. */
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
