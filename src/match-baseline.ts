// One matcher for every stored expectation of a page: its pixels, its
// aria tree and the layout of its marked nodes, each in its own file
// under one name, so a page has one name and one update flow.

import { existsSync } from "node:fs";

import { toMatchAriaNamed } from "./a11y.ts";
import {
  type BaselineOptions,
  baselinePaths,
  defaultVariant,
  resolveBaseline,
} from "./baseline.ts";
import { processEnv } from "./env.ts";
import { type ImageMatchOptions, isShootable, matchImage } from "./image.ts";
import {
  type LayoutCompareOptions,
  type LayoutPage,
  toMatchLayoutNamed,
} from "./layout.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import { failureMessage } from "./message.ts";

/**
 * Which of a page's baselines `toMatchBaseline` holds, where they
 * live, and how the pixels and the layout compare. A page holds its
 * pixels and aria tree, and the layout of its `data-plautus` nodes
 * when it has some or a layout baseline exists. `false` leaves one
 * out; naming any `true` holds only those named, so
 * `{ layout: true }` holds the layout alone. PNG bytes and a locator
 * hold pixels alone.
 */
export interface BaselineMatchOptions
  extends BaselineOptions, ImageMatchOptions, LayoutCompareOptions {
  /** Hold the pixels, `<name>.<variant>.png`. */
  readonly pixels?: boolean;
  /** Hold the `data-plautus` nodes' layout, `<name>.<variant>.layout.json`. */
  readonly layout?: boolean;
  /** Hold the aria tree, `<name>.aria.yml`. */
  readonly aria?: boolean;
}

// In this order, because the aria tree and layout read the page
// before the shot, so a read can't land mid-shot.
const FACETS = ["aria", "layout", "pixels"] as const;
type Facet = (typeof FACETS)[number];

interface BaselinePage extends LayoutPage {
  emulateMedia(options: Record<string, unknown>): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// A page, not a locator: a locator's evaluate runs on its element and
// it can't emulate media, so it has no aria tree or layout to read.
function isPage(value: unknown): value is BaselinePage {
  return (
    isRecord(value) &&
    typeof value["evaluate"] === "function" &&
    typeof value["emulateMedia"] === "function"
  );
}

// The marks are counted rather than read, so a page without them
// costs one evaluate, not a layout readback.
async function readHasMarks(page: LayoutPage): Promise<boolean> {
  try {
    return await page.evaluate(
      () => document.querySelector("[data-plautus]") !== null,
    );
  } catch {
    return false;
  }
}

function layoutStored(name: string, options: BaselineOptions): boolean {
  const variant = options.variant ?? defaultVariant("layout", processEnv());
  const paths = baselinePaths(
    options.testFile ?? Bun.main,
    name,
    "layout",
    variant,
  );
  return existsSync(paths.baseline);
}

// Naming facets `true` picks them, since a test that holds one
// shouldn't have to switch off the rest; otherwise a page holds its
// aria tree and pixels, and its layout only where there is one
// to hold.
async function facetsOf(
  received: unknown,
  name: string,
  options: BaselineMatchOptions,
): Promise<Facet[]> {
  if (received instanceof Uint8Array) return ["pixels"];
  if (isRecord(received) && Array.isArray(received["nodes"])) return ["layout"];
  if (typeof received === "string") return ["aria"];
  const named: Facet[] = FACETS.filter((facet) => options[facet] === true);
  if (named.length > 0) return named;
  const page = isPage(received);
  const facets: Facet[] = [];
  if (options.aria !== false && page) facets.push("aria");
  if (
    options.layout !== false &&
    page &&
    (layoutStored(name, options) || (await readHasMarks(received)))
  )
    facets.push("layout");
  if (options.pixels !== false && isShootable(received)) facets.push("pixels");
  return facets;
}

async function matchFacet(
  facet: Facet,
  hint: string,
  received: unknown,
  name: string,
  options: BaselineMatchOptions,
): Promise<MatcherReturnType> {
  if (facet === "aria") return toMatchAriaNamed(hint, received, name, options);
  if (facet === "layout")
    return toMatchLayoutNamed(hint, received, name, options);
  const bytes =
    received instanceof Uint8Array
      ? received
      : isShootable(received)
        ? new Uint8Array(await received.screenshot())
        : undefined;
  return matchImage(hint, received, bytes, name, options);
}

// Each facet's message opens with the hint; the combined one keeps it
// once, so a page that breaks two baselines reads as one failure.
function combine(
  hint: string,
  received: unknown,
  name: string,
  results: readonly MatcherReturnType[],
): MatcherReturnType {
  const pass = results.every((result) => result.pass);
  const shown = pass ? results : results.filter((result) => !result.pass);
  return {
    pass,
    name: "toMatchBaseline",
    actual: received,
    expected: name,
    message: () =>
      `${hint}\n${shown
        .map((result) => result.message().split("\n").slice(1).join("\n"))
        .join("\n\n")}`,
  };
}

// Named apart from its matcher key, since it does I/O, which a `to`
// name would hide. The name resolves before any read, so a call
// outside a test, or a second unnamed one in a test, fails before the
// page is touched. It throws rather than rejects, since bun:test
// replaces a rejected matcher's message with its own.
function holdBaseline(
  this: ExpectMatcherState,
  received: unknown,
  nameOrOptions?: string | Uint8Array | BaselineMatchOptions,
  maybeOptions: BaselineMatchOptions = {},
): Promise<MatcherReturnType> {
  const hintOf = (expected: string): string =>
    this.utils.matcherHint("toMatchBaseline", "received", expected, {
      isNot: this.isNot,
    });
  if (nameOrOptions instanceof Uint8Array) {
    return matchBaseline(hintOf("png"), received, nameOrOptions, maybeOptions);
  }
  const options =
    typeof nameOrOptions === "object" ? nameOrOptions : maybeOptions;
  const { name, testFile } = resolveBaseline(
    "toMatchBaseline",
    typeof nameOrOptions === "string" ? nameOrOptions : undefined,
    options.testFile,
  );
  return matchBaseline(hintOf(JSON.stringify(name)), received, name, {
    ...options,
    testFile,
  });
}

async function matchBaseline(
  hint: string,
  received: unknown,
  name: string | Uint8Array,
  options: BaselineMatchOptions,
): Promise<MatcherReturnType> {
  // PNG bytes in hand are an inline expectation: pixels alone, with
  // nothing written.
  if (name instanceof Uint8Array) {
    const bytes =
      received instanceof Uint8Array
        ? received
        : isShootable(received)
          ? new Uint8Array(await received.screenshot())
          : undefined;
    return matchImage(hint, received, bytes, name, options);
  }
  const facets = await facetsOf(received, name, options);
  if (facets.length === 0) {
    return {
      pass: false,
      name: "toMatchBaseline",
      actual: received,
      expected: name,
      message: () =>
        failureMessage(hint, {
          verdict: "Nothing to hold to a baseline",
          footer:
            "pass a page, a locator, PNG bytes, a layout snapshot or an aria tree",
        }),
    };
  }
  const results: MatcherReturnType[] = [];
  for (const facet of facets)
    results.push(await matchFacet(facet, hint, received, name, options));
  return combine(hint, received, name, results);
}

// index.ts spreads these into `matchers`, so a test extends with
// one object.
export const baselineMatchers: {
  /**
   * Holds a page to the baselines stored under one name: its pixels,
   * its aria tree, and the layout of its `data-plautus` nodes when it
   * has some or a layout baseline exists. A page that breaks two fails
   * once, naming both. A locator or PNG bytes hold pixels alone, a
   * layout snapshot its layout, an aria snapshot string its tree; PNG
   * bytes as `name` compare inline, with no file. The first run writes
   * each baseline and passes; with `CI` set, a missing one fails.
   *
   * Without a name, the running test names it: its describe titles and
   * its own, lowercase, each run of other characters a `-`, so
   * `describe("checkout")` with `test("pays")` holds `checkout-pays`.
   * A second unnamed call in one test, a test sharing its title with
   * an earlier one in the file, and a call outside a test each throw
   * before reading the page, asking for a name. Name the second state
   * a test holds, and any baseline a helper or loop holds.
   *
   * ```ts
   * await expect(page).toMatchBaseline();
   * await expect(page).toMatchBaseline({ pixels: false });
   * await expect(page).toMatchBaseline("saved");
   * ```
   */
  readonly toMatchBaseline: typeof holdBaseline;
} = { toMatchBaseline: holdBaseline };
