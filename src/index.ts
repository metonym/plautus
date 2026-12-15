// Parity checks on statius: image matchers and the native
// pixel diff behind them, named baselines on disk with an
// update mode, the host page they run on, the
// settle that ends fixed sleeps, the perf gates that hold
// frame medians, p95s, and long frames to a budget, the
// deterministic freeze that pins the clock, random, caret,
// animations, media, viewport, and the network so a page's
// canvas readbacks repeat identical, the
// layout hash that names rects plus curated styles per
// [data-parity] node so token drift is caught without
// a PNG decode, the native ImageRenderer harness that
// renders generated SwiftUI at 2x without a window or
// a simulator, compiling a consumer's view file and
// rendering a batch of rows in one process, the native
// against web compare that shoots a view's web twin at
// 2x and holds it to the render, the a11y gates that
// hold contrast, axe, aria snapshots, and media in
// parity, the request order
// log that holds fast typing intents to send order and
// the page's render to the latest response, and
// the warm budget that times rows per minute with the
// run's measured RSS.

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
  a11yMatchers,
  checkContrast,
  collectContrastNodes,
  CONTRAST_LARGE_BOLD_FONT_PX,
  CONTRAST_LARGE_FONT_PX,
  CONTRAST_RATIO_LARGE_TEXT,
  CONTRAST_RATIO_NON_TEXT,
  CONTRAST_RATIO_TEXT,
  contrastGrade,
  contrastOf,
  contrastRatio,
  contrastThreshold,
  emulateA11yMedia,
  isLargeText,
  matchesAriaTemplate,
  readA11yMedia,
  readAriaSnapshot,
  runAxeSweep,
} from "./a11y.ts";
export type {
  BaselineKind,
  BaselineOptions,
  BaselinePaths,
  NamedBaseline,
} from "./baseline.ts";
export { baselinePaths, defaultVariant } from "./baseline.ts";
export type { WarmReport } from "./budget.ts";
export { formatWarmReport, measureWarmRows } from "./budget.ts";
export type { PlautusConfig, PresetConfig, RuleConfig } from "./config.ts";
export type { DiffRgbaOptions, RgbaDiff } from "./diff-native.ts";
export {
  compositeOver,
  diffNativeAvailable,
  diffRgba,
  diffRgbaJs,
  diffRgbaNative,
  ensureNativeDiff,
  nativeDiffSourcePath,
} from "./diff-native.ts";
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
  FREEZE_VIEWPORT,
  freezeClock,
  freezeFonts,
  freezeInitScript,
  freezeMedia,
  freezeNetwork,
  freezePage,
  freezeViewport,
  hashBytes,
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
  BASELINE_MAX_DIFFS_PERCENT,
  compareImages,
  countPixels,
  decodePng,
  decodePngJs,
  encodePng,
  PARITY_DIFF_GAP,
  PARITY_MAX_DIFFS_PERCENT,
  PARITY_TOLERANCE,
  pixelAt,
  pngSize,
  screenshotPixels,
} from "./image.ts";
export { imageParityMatchers } from "./image.ts";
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
  LAYOUT_HASH_PROPERTIES,
  LAYOUT_HASH_ROUND_TO,
  LAYOUT_TOLERANCE_PX,
  layoutMatchers,
  readLayout,
} from "./layout.ts";
export type {
  NativeTwinLocator,
  NativeWebOptions,
  NativeWebPage,
  NativeWebReport,
} from "./native-web.ts";
export {
  compareNativeWeb,
  NATIVE_WEB_MAX_DIFFS_PERCENT,
  nativeWebMatchers,
  nativeWebMessage,
} from "./native-web.ts";
export type {
  NativeBatchOptions,
  NativeKeySource,
  NativeManifestRow,
  NativeRenderOptions,
  NativeRenderResult,
  NativeRgb,
  NativeRow,
  NativeSize,
  NativeSources,
  NativeTheme,
  NativeViewName,
} from "./native.ts";
export {
  ensureNativeRenderer,
  NATIVE_PIXEL_SIZE,
  NATIVE_POINT_SIZE,
  NATIVE_SCALE,
  NATIVE_THEMES,
  NATIVE_VIEW_NAMES,
  nativeBackground,
  nativeBuildKey,
  nativeFileName,
  nativeMainSource,
  nativeManifest,
  nativeRendererAvailable,
  nativeRendererSourcePath,
  nativeRows,
  nativeRowSize,
  nativeViewsSourcePath,
  renderNativeRow,
  renderNativeRows,
} from "./native.ts";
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
  RENDERED_SEQ_ATTRIBUTE,
  REQUEST_ORDER_CAPACITY,
  requestOrderMatchers,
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
  checkBudget,
  groupInteractions,
  PERF_DEFAULT_DURATION_MS,
  PERF_DEFAULT_MAX_LONG,
  PERF_DEFAULT_MAX_MEDIAN_MS,
  PERF_DEFAULT_MAX_P95_MS,
  PERF_DEFAULT_SAMPLES,
  PERF_EVENT_THRESHOLD_MS,
  PERF_FLUSH_TIMEOUT_MS,
  PERF_LONG_FRAME_MS,
  perfMatchers,
  sampleFrames,
  sampleInteractions,
  sampleLatency,
  sampleScrollFrames,
  summarizeFrames,
  summarizeInteractions,
  summarizeLongFrames,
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
  RuleJob,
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
export {
  findRuleProblems,
  findRuleProblemsMany,
  RULE_PRINCIPLES,
  ruleMatchers,
  setRuleDefaults,
} from "./rules.ts";
export type {
  SettleLocator,
  SettleOptions,
  SettlePage,
  TrackTimersOptions,
  TrackTimersPage,
} from "./settle.ts";
export {
  SETTLE_TIMEOUT_MS,
  settlePage,
  settleScroll,
  trackTimers,
} from "./settle.ts";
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
import { nativeWebMatchers as nativeWeb } from "./native-web.ts";
import { requestOrderMatchers as order } from "./order.ts";
import { perfMatchers as perf } from "./perf.ts";
import { ruleMatchers as rules } from "./rules.ts";
/** Every matcher together: pass them all to `expect.extend`. */
export const parityMatchers: typeof imageMatchers &
  typeof perf &
  typeof layout &
  typeof a11y &
  typeof order &
  typeof nativeWeb &
  typeof rules = {
  ...imageMatchers,
  ...perf,
  ...layout,
  ...a11y,
  ...order,
  ...nativeWeb,
  ...rules,
};
