// `plautus/perf`: frame, scroll and interaction timing against
// budgets, and warm-row measurement. Apart from the root, since few
// suites time a page and the rest shouldn't load the samplers.

export type { WarmReport } from "./budget.ts";
export { formatWarmReport, measureWarmRows } from "./budget.ts";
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
} from "./perf-sample.ts";
export {
  sampleFrames,
  sampleInteractions,
  sampleLatency,
  sampleScrollFrames,
  summarizeFrames,
} from "./perf-sample.ts";
export { perfMatchers } from "./perf-sample.ts";
