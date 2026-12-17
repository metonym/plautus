// plautus: UI quality checks for statius. The root holds what a test
// writes: the matchers, the design rules and their sweep, settling and
// freezing a page, reading its pixels, contrast and aria tree, and
// sampling its speed and request order; `watch` records a run's errors and
// `announcements` what its live regions said. The SwiftUI harness is
// `plautus/native`; defaults are documented, not exported.

export type {
  A11yPage,
  AriaNode,
  AxeSweepOptions,
  ContrastLocator,
  ContrastOfOptions,
} from "./a11y.ts";
export {
  contrastOf,
  contrastRatio,
  matchesAriaTemplate,
  readAriaSnapshot,
} from "./a11y.ts";
export type { Announcement, AnnouncementsOptions } from "./announcements.ts";
export { announcements } from "./announcements.ts";
export type { BaselineOptions } from "./baseline.ts";
export type { PlautusConfig, PresetConfig, RuleConfig } from "./config.ts";
export type { PlautusErrorCode, PlautusErrorKind } from "./errors.ts";
export { PlautusError } from "./errors.ts";
export type { FixtureModeOptions } from "./fixture-mode.ts";
export { fixtureMode } from "./fixture-mode.ts";
export type {
  FreezeFont,
  FreezeOptions,
  FreezePage,
  FreezeRoute,
  FreezeStub,
  LensOptions,
  LensReadback,
} from "./freeze.ts";
export { freeze, readLens } from "./freeze.ts";
export type {
  DecodedImage,
  ImageDiffReport,
  ImageMatchOptions,
  MaskRect,
  PixelCount,
  PixelCountOptions,
  Pixels,
  PixelShare,
  PixelsTarget,
} from "./image.ts";
export { compareImages, pixels } from "./image.ts";
export type {
  LayoutCompareOptions,
  LayoutDifference,
  LayoutHashOptions,
  LayoutHashReport,
  LayoutNodeSnapshot,
  LayoutPage,
  LayoutReadback,
  LayoutRect,
  LayoutSnapshot,
} from "./layout.ts";
export {
  compareLayoutSnapshots,
  hashLayoutSnapshot,
  readLayout,
} from "./layout.ts";
export type { BaselineMatchOptions } from "./match-baseline.ts";
export type {
  AlignedOptions,
  AxeOptions,
  ContrastOptions,
  DialogOptions,
  FeedbackOptions,
  HoldStillOptions,
  PageOverflowOptions,
  PitchOptions,
  ProximityOptions,
  ReadableOptions,
  RuleArgs,
  RuleDefaults,
  RuleEdge,
  RuleFinding,
  RuleJob,
  RuleName,
  RuleOptions,
  RulePrinciple,
  RulesCdpSession,
  RuleScope,
  RulesLocator,
  RulesPage,
  RuleSpec,
  RuleState,
  ShiftOptions,
  SingleRingOptions,
  SpacingOptions,
  StatesOptions,
  StrayScrollOptions,
  TabOptions,
  TabularOptions,
  TargetSizeOptions,
  TokensOptions,
  TouchOptions,
} from "./rules.ts";
export { audit, configure, hold, RULES } from "./rules.ts";
export type {
  SettleLocator,
  SettleOptions,
  SettlePage,
  SettleTargetPage,
  TrackTimersOptions,
  TrackTimersPage,
} from "./settle.ts";
export { settle, trackRequests, trackTimers } from "./settle.ts";
export type {
  SweepAxis,
  SweepCase,
  SweepCases,
  SweepCaseValue,
  SweepContainer,
  SweepEntry,
  SweepIgnore,
  SweepOptions,
  SweepPage,
  SweepReport,
  SweepRoute,
  SweepRule,
  SweepSetting,
  SweepStart,
  SweepToken,
  SweepVariant,
} from "./sweep.ts";
export { sweep } from "./sweep.ts";
export type {
  Watch,
  WatchEvent,
  WatchOptions,
  WatchPage,
  WatchRequest,
} from "./watch.ts";
export { watch } from "./watch.ts";
import { baselineMatchers as baselines } from "./match-baseline.ts";
import { ruleMatchers as rules } from "./rules.ts";
import { watchMatchers as watches } from "./watch.ts";
/**
 * Every web matcher, for `expect.extend(matchers)`: `toHold` for the
 * design rules, `toMatchBaseline` for baselines, and `toBeClean` for a
 * run `watch` recorded. Perf and request order matchers come from
 * `plautus/perf` and `plautus/order`. `plautus/native` has the
 * native twin's.
 */
export const matchers: typeof baselines & typeof rules & typeof watches = {
  ...baselines,
  ...rules,
  ...watches,
};
