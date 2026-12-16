// plautus: UI quality checks for statius. The root holds what a test
// writes: the matchers, the design rules and their sweep, settling and
// freezing a page, reading its pixels, contrast and aria tree, and
// sampling its speed and request order. The SwiftUI harness is
// `plautus/native`; defaults are documented, not exported.

export type {
  A11yMediaState,
  A11yPage,
  AriaNode,
  AxeReport,
  AxeSweepOptions,
  AxeViolation,
  ContrastInput,
  ContrastLocator,
  ContrastNode,
  ContrastOfOptions,
  ContrastReport,
  ContrastSweep,
} from "./a11y.ts";
export {
  checkContrast,
  collectContrastNodes,
  contrastOf,
  contrastRatio,
  emulateA11yMedia,
  readA11yMedia,
  readAriaSnapshot,
  runAxeSweep,
} from "./a11y.ts";
export type {
  BaselineKind,
  BaselineOptions,
  NamedBaseline,
} from "./baseline.ts";
export type { WarmReport } from "./budget.ts";
export { formatWarmReport, measureWarmRows } from "./budget.ts";
export type { PlautusConfig, PresetConfig, RuleConfig } from "./config.ts";
export type { DiffRgbaOptions, RgbaDiff } from "./diff-native.ts";
export { diffNativeAvailable, diffRgba } from "./diff-native.ts";
export type { PlautusErrorCode, PlautusErrorKind } from "./errors.ts";
export { PlautusError } from "./errors.ts";
export type {
  FreezeFont,
  FreezeOptions,
  FreezePage,
  FreezeRoute,
  FreezeStub,
  LensOptions,
  LensReadback,
} from "./freeze.ts";
export {
  finishAnimations,
  FREEZE_SEED,
  FREEZE_TIME,
  freezeClock,
  freezeFonts,
  freezeInitScript,
  freezeMedia,
  freezeNetwork,
  freezePage,
  freezeViewport,
  readLens,
} from "./freeze.ts";
export type {
  CountPixelsOptions,
  CountPixelsResult,
  DecodedImage,
  ImageDiffReport,
  ImageMatchOptions,
  ParityMaskRect,
  PixelShare,
  PixelsTarget,
  PngSize,
} from "./image.ts";
export {
  compareImages,
  countPixels,
  decodePng,
  encodePng,
  pixelAt,
  pngSize,
  screenshotPixels,
} from "./image.ts";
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
export type {
  RenderedResponseReport,
  RenderedSeqOptions,
  RenderedSeqPage,
  RequestOrderEntry,
  RequestOrderLog,
  RequestOrderOptions,
  RequestOrderPage,
  RequestOrderReport,
  ResponseOrder,
  ResponseOrderEntry,
  ResponseOrderLog,
  ResponseOrderOptions,
  ResponseOrderPage,
  SeqReader,
} from "./order.ts";
export {
  compareRenderedResponse,
  compareRequestOrder,
  createRequestOrderLog,
  createResponseOrderLog,
  extractSeq,
  readRenderedSeq,
  startRequestOrder,
  startResponseOrder,
} from "./order.ts";
export type { ParityOptions } from "./parity-mode.ts";
export { parityMode } from "./parity-mode.ts";
export type {
  EventTimingEntry,
  InteractionCdpSession,
  InteractionOptions,
  InteractionPage,
  InteractionReadings,
  InteractionReport,
  InteractionSample,
  InteractionStep,
  LatencyBudget,
  LatencySampleOptions,
  LongFrameEntry,
  LongFrameSummary,
  PerfBudget,
  PerfPage,
  PerfReport,
  PerfStats,
  PerfUnavailable,
  SampleOptions,
  ScrollBudget,
  ScrollSampleOptions,
} from "./perf.ts";
export {
  sampleFrames,
  sampleInteractions,
  sampleLatency,
  sampleScrollFrames,
  summarizeFrames,
} from "./perf.ts";
export type {
  AlignedOptions,
  HoldStillOptions,
  PageOverflowOptions,
  PitchOptions,
  ProximityOptions,
  ReadableOptions,
  RuleDefaults,
  RuleEdge,
  RuleFinding,
  RuleName,
  RuleOptions,
  RulePrinciple,
  RulesCdpSession,
  RuleScope,
  RulesLocator,
  RulesPage,
  RuleState,
  SingleRingOptions,
  SpacingOptions,
  StatesOptions,
  StrayScrollOptions,
  TabOptions,
  TargetSizeOptions,
  TokensOptions,
  TouchOptions,
} from "./rules.ts";
export { findRuleProblems, RULES, setRuleDefaults } from "./rules.ts";
export type {
  SettleLocator,
  SettleOptions,
  SettlePage,
  TrackTimersOptions,
  TrackTimersPage,
} from "./settle.ts";
export { settlePage, settleScroll, trackTimers } from "./settle.ts";
export type { ShootOptions, ShootPage } from "./shoot.ts";
export { shootPage, shootRows } from "./shoot.ts";
export type {
  SweepAxis,
  SweepEntry,
  SweepIgnore,
  SweepOptions,
  SweepPage,
  SweepReport,
  SweepRule,
  SweepStart,
  SweepVariant,
} from "./sweep.ts";
export {
  sweepColorScheme,
  sweepContainer,
  sweepDir,
  sweepForcedColors,
  sweepPseudoLocale,
  sweepReducedMotion,
  sweepRules,
  sweepTextSpacing,
  sweepTextZoom,
  sweepWidth,
} from "./sweep.ts";
import { a11yMatchers as a11y } from "./a11y.ts";
import { imageParityMatchers as imageMatchers } from "./image.ts";
import { layoutMatchers as layout } from "./layout.ts";
import { requestOrderMatchers as order } from "./order.ts";
import { perfMatchers as perf } from "./perf.ts";
import { ruleMatchers as rules } from "./rules.ts";
/**
 * Every web matcher, for `expect.extend(matchers)`: the design rules,
 * screenshots, layout hashes, a11y, perf and request order.
 * `plautus/native` has the native twin's.
 */
export const matchers: typeof imageMatchers &
  typeof perf &
  typeof layout &
  typeof a11y &
  typeof order &
  typeof rules = {
  ...imageMatchers,
  ...perf,
  ...layout,
  ...a11y,
  ...order,
  ...rules,
};
