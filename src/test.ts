// `plautus/test`: statius's `test`, and its `expect` with every plautus
// matcher on it, so a test file imports one line and never learns
// which entry a matcher lives in. The root's functions come along.
// Needs statius, which the other entries only load when called.

import {
  type Expect,
  expect as base,
  type PlaywrightTestArgs,
  test as statiusTest,
  type TestType,
} from "statius/test";

import { PlautusError } from "./errors.ts";
import { matchers } from "./index.ts";
import type { ExpectMatcherState } from "./matcher.ts";
import type { nativeMatchers } from "./native.ts";
import type { perfMatchers } from "./perf-sample.ts";
import type { orderMatchers } from "./request-order.ts";

// The root's functions, so one import line serves a test file; its
// types stay in `plautus`, and the deprecated `trackTimers` stays out.
export {
  contrastOf,
  contrastRatio,
  matchesAriaTemplate,
  readAriaSnapshot,
} from "./a11y.ts";
export { announcements } from "./announcements.ts";
export { PlautusError } from "./errors.ts";
export { fixtureMode } from "./fixture-mode.ts";
export { freeze, readLens } from "./freeze.ts";
export { compareImages, pixels } from "./image.ts";
export { matchers } from "./index.ts";
export {
  compareLayoutSnapshots,
  hashLayoutSnapshot,
  readLayout,
} from "./layout.ts";
export { audit, configure, hold, RULES } from "./rules.ts";
export { settle } from "./settle.ts";
export { sweep } from "./sweep.ts";
export { watch } from "./watch.ts";

type PerfMatchers = typeof perfMatchers;
type OrderMatchers = typeof orderMatchers;
type NativeMatchers = typeof nativeMatchers;

// Each key keeps the JSDoc its own entry gives it, so a hover on
// `expect(page).toLatency` reads as it does under `plautus/perf`.
type TestMatchers = typeof matchers &
  PerfMatchers &
  OrderMatchers &
  NativeMatchers;

function isMatcherMap<T extends object>(
  value: unknown,
  names: readonly (keyof T & string)[],
): value is T {
  return (
    typeof value === "object" &&
    value !== null &&
    names.every((name) => typeof Reflect.get(value, name) === "function")
  );
}

function matcherMap<T extends object>(
  module: unknown,
  key: string,
  names: readonly (keyof T & string)[],
): T {
  const map: unknown =
    typeof module === "object" && module !== null
      ? Reflect.get(module, key)
      : undefined;
  if (isMatcherMap<T>(map, names)) return map;
  throw new PlautusError(
    "PL_INTERNAL",
    `plautus/test: ${key} is missing ${names.join(", ")}`,
  );
}

// The perf, order and native matchers load on their first call, so
// importing this entry costs no more than the root does. A
// synchronous require keeps a matcher that answers at once
// synchronous: `toRequestInOrder`, and `toLatency` on samples, aren't
// awaited, here as under their own entries.
const perf = (): PerfMatchers =>
  matcherMap(import.meta.require("./perf-sample.ts"), "perfMatchers", [
    "toLatency",
    "toScrollFrames",
  ]);

const order = (): OrderMatchers =>
  matcherMap(import.meta.require("./request-order.ts"), "orderMatchers", [
    "toRequestInOrder",
    "toRenderLatestResponse",
    "toSendOnce",
  ]);

// The native harness compiles Swift on macOS only, so it loads when a
// test calls `toMatchNative`, never on import.
const native = (): NativeMatchers =>
  matcherMap(import.meta.require("./native-web.ts"), "nativeWebMatchers", [
    "toMatchNative",
  ]);

function latency(
  this: ExpectMatcherState,
  ...args: Parameters<PerfMatchers["toLatency"]>
): ReturnType<PerfMatchers["toLatency"]> {
  return perf().toLatency.apply(this, args);
}

function scrollFrames(
  this: ExpectMatcherState,
  ...args: Parameters<PerfMatchers["toScrollFrames"]>
): ReturnType<PerfMatchers["toScrollFrames"]> {
  return perf().toScrollFrames.apply(this, args);
}

function requestInOrder(
  this: ExpectMatcherState,
  ...args: Parameters<OrderMatchers["toRequestInOrder"]>
): ReturnType<OrderMatchers["toRequestInOrder"]> {
  return order().toRequestInOrder.apply(this, args);
}

function renderLatestResponse(
  this: ExpectMatcherState,
  ...args: Parameters<OrderMatchers["toRenderLatestResponse"]>
): ReturnType<OrderMatchers["toRenderLatestResponse"]> {
  return order().toRenderLatestResponse.apply(this, args);
}

function sendOnce(
  this: ExpectMatcherState,
  ...args: Parameters<OrderMatchers["toSendOnce"]>
): ReturnType<OrderMatchers["toSendOnce"]> {
  return order().toSendOnce.apply(this, args);
}

function matchNative(
  this: ExpectMatcherState,
  ...args: Parameters<NativeMatchers["toMatchNative"]>
): ReturnType<NativeMatchers["toMatchNative"]> {
  return native().toMatchNative.apply(this, args);
}

const all: TestMatchers = {
  ...matchers,
  toLatency: latency,
  toScrollFrames: scrollFrames,
  toRequestInOrder: requestInOrder,
  toRenderLatestResponse: renderLatestResponse,
  toSendOnce: sendOnce,
  toMatchNative: matchNative,
};

/**
 * statius's `expect` with every plautus matcher on it: `toHold`,
 * `toMatchBaseline` and `toBeClean` from the root, `toLatency` and
 * `toScrollFrames` from `plautus/perf`, `toRequestInOrder`,
 * `toRenderLatestResponse` and `toSendOnce` from `plautus/order`, and
 * `toMatchNative` from `plautus/native`. The perf, order and native
 * matchers load on their first call.
 *
 * ```ts
 * import { expect, test, watch } from "plautus/test";
 *
 * test("home", async ({ page }) => {
 *   const run = await watch(page);
 *   await page.goto("/");
 *   await expect(page).toHold(["fits", "contrast"]);
 *   await expect(run).toBeClean();
 * });
 * ```
 */
export const expect: Expect<TestMatchers> = base.extend(all);

// Declared rather than re-exported, since the rolled-up .d.ts types a
// value re-exported from another package as a type only.
/**
 * statius's `test`: a fresh context and page per test, as Playwright's
 * fixtures give, here beside the `expect` that has every matcher.
 */
export const test: TestType<PlaywrightTestArgs> = statiusTest;
