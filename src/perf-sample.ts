// Parity perf gates: in-page rAF samplers that measure frame
// medians, p95s, and long frames, and matchers that hold those
// numbers to a budget. Median, p95, and long come from one
// evaluate that samples requestAnimationFrame deltas, and the
// scroll sampler also moves the viewport while sampling.
// sampleInteractions drives real keyboard and mouse input instead,
// and reads the browser's Event Timing and Long Animation Frames.

import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import {
  count,
  type Failure,
  failureMessage,
  joinParts,
  messagePaint,
  nameRows,
  type Paint,
  sig,
} from "./message.ts";
import { aligned, MISSING, plural, SEPARATOR } from "./terminal.ts";

// The Long Animation Frames API's line, so a long frame here is one
// there too.
export const PERF_LONG_FRAME_MS = 50;
const PERF_DEFAULT_DURATION_MS = 2_000;
const PERF_DEFAULT_SAMPLES = 60;
const PERF_DEFAULT_MAX_MEDIAN_MS = 50;
const PERF_DEFAULT_MAX_P95_MS = 100;
const PERF_DEFAULT_MAX_LONG = 5;

// The caps a matcher holds to when the caller names none, so a
// gate called without a budget can still fail.
const DEFAULT_BUDGET: PerfBudget = {
  maxMedian: PERF_DEFAULT_MAX_MEDIAN_MS,
  maxP95: PERF_DEFAULT_MAX_P95_MS,
  maxLong: PERF_DEFAULT_MAX_LONG,
};

/** Summary numbers for one sample run. */
export interface PerfStats {
  /** Samples summarized; every other field is 0 when this is. */
  readonly count: number;
  /** The mean sample, in ms. */
  readonly mean: number;
  /** The median sample in ms; the mean of the middle two for an even count. */
  readonly median: number;
  /** The 95th percentile sample in ms, by nearest rank. */
  readonly p95: number;
  /** The largest sample, in ms. */
  readonly max: number;
  /** The smallest sample, in ms. */
  readonly min: number;
  /** Samples over the long threshold, 50 ms by default. */
  readonly longFrames: number;
}

/** Budgets for a perf assertion, all optional. */
export interface PerfBudget {
  /** Median no larger than this still passes. */
  readonly maxMedian?: number;
  /** P95 no larger than this still passes. */
  readonly maxP95?: number;
  /** Long frames no more than this still passes. */
  readonly maxLong?: number;
  /** Long threshold in milliseconds. Default 50. */
  readonly longThreshold?: number;
}

/** What a perf check found. */
export interface PerfReport {
  /** The summary the budget was checked against. */
  readonly stats: PerfStats;
  /** The budget checked. */
  readonly budget: PerfBudget;
  /** The long threshold applied, in ms. */
  readonly longThreshold: number;
  /** Whether every cap the budget sets holds. */
  readonly pass: boolean;
}

/** Options for `sampleFrames`. */
export interface SampleOptions {
  /** How long to sample, in milliseconds. Default 2,000. */
  readonly durationMs?: number;
}

/** Options for `sampleScrollFrames`. */
export interface ScrollSampleOptions {
  /** How long to scroll and sample, in milliseconds. Default 2,000. */
  readonly durationMs?: number;
}

/** Options for `sampleLatency`. */
export interface LatencySampleOptions {
  /** How many latency samples to take. Default 60. */
  readonly samples?: number;
}

/** The slice of a page a perf sampler needs: one evaluate. */
export interface PerfPage {
  evaluate<R, A = undefined>(
    fn: ((arg: A) => R) | string,
    arg?: A,
  ): Promise<Awaited<R>>;
}

/**
 * Summarizes frame or latency samples: the mean, the median,
 * the 95th percentile by nearest rank, the min and the max,
 * and how many samples pass the long threshold. The threshold
 * defaults to 50 ms and empty samples report zeros.
 */
export function summarizeFrames(
  frames: readonly number[],
  longThreshold: number = PERF_LONG_FRAME_MS,
): PerfStats {
  if (frames.length === 0) {
    return {
      count: 0,
      mean: 0,
      median: 0,
      p95: 0,
      max: 0,
      min: 0,
      longFrames: 0,
    };
  }
  const sorted: readonly number[] = [...frames].sort((a, b) => a - b);
  const sum = frames.reduce((acc, value) => acc + value, 0);
  const mean = sum / frames.length;
  const n = sorted.length;
  let medianValue: number;
  if (n % 2 === 0) {
    const lo = sorted[n / 2 - 1] ?? 0;
    const hi = sorted[n / 2] ?? 0;
    medianValue = (lo + hi) / 2;
  } else {
    medianValue = sorted[Math.floor(n / 2)] ?? 0;
  }
  const p95Index = Math.ceil(0.95 * n) - 1;
  const p95 = sorted[p95Index] ?? 0;
  const longFrames = frames.filter((value) => value > longThreshold).length;
  const max = sorted[n - 1] ?? 0;
  const min = sorted[0] ?? 0;
  return {
    count: n,
    mean,
    median: medianValue,
    p95,
    max,
    min,
    longFrames,
  };
}

// Checks the summary against the budgets. Each budget that
// is set must hold; a budget with no caps always passes.
// The long threshold defaults to 50 ms.
export function checkBudget(
  stats: PerfStats,
  budget: PerfBudget = {},
): PerfReport {
  const longThreshold = budget.longThreshold ?? PERF_LONG_FRAME_MS;
  const medianOk =
    budget.maxMedian === undefined || stats.median <= budget.maxMedian;
  const p95Ok = budget.maxP95 === undefined || stats.p95 <= budget.maxP95;
  const longOk =
    budget.maxLong === undefined || stats.longFrames <= budget.maxLong;
  return {
    stats,
    budget,
    longThreshold,
    pass: medianOk && p95Ok && longOk,
  };
}

function statsFor(frames: readonly number[], budget: PerfBudget): PerfReport {
  const stats = summarizeFrames(
    frames,
    budget.longThreshold ?? PERF_LONG_FRAME_MS,
  );
  return checkBudget(stats, budget);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPerfStats(value: unknown): value is PerfStats {
  return (
    isRecord(value) &&
    typeof value["count"] === "number" &&
    typeof value["median"] === "number" &&
    typeof value["p95"] === "number"
  );
}

function isPerfPage(value: unknown): value is PerfPage {
  return (
    isRecord(value) &&
    typeof value["evaluate"] === "function" &&
    !Array.isArray(value)
  );
}

function isNumericArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "number")
  );
}

interface SampleRequest {
  readonly kind: "frames" | "scroll" | "latency";
  // Milliseconds, or for `latency` the number of samples.
  readonly amount: number;
}

// Runs in the page, so it is self-contained. A frozen page's clock
// holds requestAnimationFrame and performance.now, so it samples on
// the ones freeze kept.
async function sampleInPage(request: SampleRequest): Promise<number[]> {
  const { kind, amount } = request;
  const kept: unknown = Reflect.get(window, "__plautusTimers");
  const keep = (name: string): unknown =>
    typeof kept === "object" && kept !== null
      ? Reflect.get(kept, name)
      : undefined;
  const keptFrame = keep("requestAnimationFrame");
  const keptNow = keep("now");
  const now = (): number => {
    const read: unknown =
      typeof keptNow === "function"
        ? Reflect.apply(keptNow, undefined, [])
        : undefined;
    return typeof read === "number" ? read : performance.now();
  };
  const frame = (): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => resolve();
      if (typeof keptFrame === "function") {
        Reflect.apply(keptFrame, undefined, [done]);
      } else {
        requestAnimationFrame(done);
      }
    });
  const deltas: number[] = [];

  if (kind === "frames") {
    const start = now();
    let last = start;
    do {
      await frame();
      const at = now();
      deltas.push(at - last);
      last = at;
    } while (last - start < amount);
    return deltas;
  }

  if (kind === "scroll") {
    const doc = document.documentElement;
    const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
    const totalSteps = Math.max(6, Math.floor(amount / 33));
    for (let i = 0; i < totalSteps; i++) {
      const target = (i + 1) * (maxScroll / totalSteps);
      const t0 = now();
      window.scrollTo(0, target);
      await frame();
      await frame();
      deltas.push(now() - t0);
    }
    window.scrollTo(0, 0);
    return deltas;
  }

  const el = document.createElement("div");
  el.style.position = "absolute";
  el.style.left = "0px";
  el.style.width = "10px";
  el.style.height = "10px";
  el.style.background = "rgb(200,200,200)";
  document.body.appendChild(el);
  for (let i = 0; i < amount; i++) {
    const t0 = now();
    el.style.transform = `translateX(${i % 2 === 0 ? "10px" : "0px"})`;
    await frame();
    await frame();
    deltas.push(now() - t0);
  }
  el.remove();
  return deltas;
}

/**
 * Samples requestAnimationFrame deltas in the page for
 * `durationMs` and returns them in milliseconds. The first
 * delta is the interval to the first frame after the
 * sampler starts, so a short duration yields few frames.
 */
export async function sampleFrames(
  page: PerfPage,
  options: SampleOptions = {},
): Promise<number[]> {
  const durationMs = options.durationMs ?? PERF_DEFAULT_DURATION_MS;
  return page.evaluate(sampleInPage, { kind: "frames", amount: durationMs });
}

/**
 * Scrolls the page top to bottom step by step while
 * sampling, and returns the time from each scroll to the
 * second frame after it, in milliseconds. The scroll
 * and the sample are coupled per step, so each entry is
 * what a scroll frame costs.
 */
export async function sampleScrollFrames(
  page: PerfPage,
  options: ScrollSampleOptions = {},
): Promise<number[]> {
  const durationMs = options.durationMs ?? PERF_DEFAULT_DURATION_MS;
  return page.evaluate(sampleInPage, { kind: "scroll", amount: durationMs });
}

/**
 * Measures interaction latency as the time from a style
 * mutation to the second frame after it, over `samples`
 * iterations, and returns the latencies in milliseconds.
 * The element is removed before returning.
 */
export async function sampleLatency(
  page: PerfPage,
  options: LatencySampleOptions = {},
): Promise<number[]> {
  const samples = options.samples ?? PERF_DEFAULT_SAMPLES;
  return page.evaluate(sampleInPage, { kind: "latency", amount: samples });
}

// Event Timing reports no entry under this, the smallest
// `durationThreshold` a browser takes, so nothing faster is measured.
export const PERF_EVENT_THRESHOLD_MS = 16;
// Event Timing rounds durations to 8 ms, so entries whose paint
// lands within 8 ms of each other shared it.
const SAME_PAINT_MS = 8;
export const PERF_FLUSH_TIMEOUT_MS = 2_000;

/** One input step on a target, driven through real input. */
export type InteractionStep =
  | {
      /** Clicks the center of the first element this selector matches. */
      readonly click: string;
    }
  | {
      /** Types this text with `page.keyboard.type`. */
      readonly type: string;
      /** Focuses the first match first; else types into the focus. */
      readonly target?: string;
    }
  | {
      /** Presses this key or combo with `page.keyboard.press`. */
      readonly press: string;
      /** Focuses the first match first; else presses on the focus. */
      readonly target?: string;
    };

/** The DevTools session slice the CPU throttle needs. */
export interface InteractionCdpSession {
  send(
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ): Promise<unknown>;
  detach(): Promise<void>;
}

/** The page slice `sampleInteractions` drives: input and one evaluate. */
export interface InteractionPage extends PerfPage {
  readonly keyboard: {
    type(text: string): Promise<void>;
    press(key: string): Promise<void>;
  };
  readonly mouse: {
    click(x: number, y: number): Promise<void>;
  };
  /** Needed only for `cpuThrottle`: Chromium's DevTools session. */
  context?(): {
    newCDPSession(page: InteractionPage): Promise<InteractionCdpSession>;
  };
}

/** Options for `sampleInteractions`. */
export interface InteractionOptions {
  /**
   * Slows the page's main thread this many times through CDP
   * `Emulation.setCPUThrottlingRate` (Chromium only), and resets it
   * to 1 after. Default 1, no throttle.
   */
  readonly cpuThrottle?: number;
}

/** One Event Timing entry, as the page saw it. */
export interface EventTimingEntry {
  /** The event type: `pointerdown`, `keydown`, `click`. */
  readonly name: string;
  /** The interaction it belongs to, or 0 for none, as a move or hover. */
  readonly interactionId: number;
  /** When the input happened, in ms on the page's `performance.now`. */
  readonly startTime: number;
  /** Ms from the input to the next paint, rounded to 8 by the browser. */
  readonly duration: number;
  /** When its handlers started, in ms on the page's `performance.now`. */
  readonly processingStart: number;
  /** When its handlers ended, in ms on the page's `performance.now`. */
  readonly processingEnd: number;
  /** The target as `tag#id`, `tag[data-plautus=…]`, or `tag`. */
  readonly target: string;
}

/** One Long Animation Frame entry, as the page saw it. */
export interface LongFrameEntry {
  /** When the frame started, in ms on the page's `performance.now`. */
  readonly startTime: number;
  /** The frame's length in ms, from its start to the end of rendering. */
  readonly duration: number;
  /** Ms the frame blocked input, as the browser reports it. */
  readonly blockingDuration: number;
  /** The longest script's invoker, or null when none was attributed. */
  readonly script: string | null;
  /** The longest script's duration in ms, 0 when none was attributed. */
  readonly scriptDuration: number;
}

/** What a page could not measure, and why. */
export interface PerfUnavailable {
  /** The browser API, or the CPU throttle, that could not be used. */
  readonly what: "event-timing" | "long-animation-frame" | "cpu-throttle";
  /** Why, as the failure message prints it. */
  readonly reason: string;
}

/** The raw readings of one interaction run, before summary. */
export interface InteractionReadings {
  /** Event Timing entries, or null when the page has no Event Timing. */
  readonly events: readonly EventTimingEntry[] | null;
  /** Long Animation Frames, or null when the page has none. */
  readonly frames: readonly LongFrameEntry[] | null;
  /** Interactions the page counted: keydowns and pointerdowns. */
  readonly count: number;
  /** The APIs the page lacks, each with the reason. */
  readonly unavailable: readonly PerfUnavailable[];
}

/** One interaction, its Event Timing entries grouped by interactionId. */
export interface InteractionSample {
  /** The `interactionId` its entries share. */
  readonly id: number;
  /** "click on button#slow", "keyboard on input#field". */
  readonly name: string;
  /** Each event type among its entries, once, in the order seen. */
  readonly events: readonly string[];
  /** The longest entry's duration, from input to the next paint. */
  readonly duration: number;
  /**
   * Ms from the input to its handlers starting, for the first entry
   * that shares the longest one's paint.
   */
  readonly inputDelay: number;
  /**
   * Ms from the first handler start to the last handler end, among
   * the entries that share the longest one's paint.
   */
  readonly processing: number;
  /** Ms from the last handler end to the paint. */
  readonly presentation: number;
}

/** The long animation frames of one run. */
export interface LongFrameSummary {
  /** Long animation frames seen during the run. */
  readonly count: number;
  /** The longest frame, or null when there were none. */
  readonly worst: LongFrameEntry | null;
  /** Every frame's `blockingDuration` summed, in ms. */
  readonly blocking: number;
}

/** What `sampleInteractions` measured. */
export interface InteractionReport {
  /** Tells this report apart from samples or stats in `toLatency`. */
  readonly kind: "interactions";
  /** Interactions over the threshold, slowest first. */
  readonly interactions: readonly InteractionSample[];
  /** Interactions the page counted, measured or not. */
  readonly count: number;
  /**
   * One latency per counted interaction: the measured ones, and
   * PERF_EVENT_THRESHOLD_MS for each that stayed under it, an upper
   * bound. Empty when Event Timing is unavailable.
   */
  readonly latencies: readonly number[];
  /** The slowest interaction, or null when Event Timing is unavailable. */
  readonly worst: number | null;
  /**
   * INP's estimate: the slowest after skipping one per 50
   * interactions, about the 98th percentile. Null when unavailable.
   */
  readonly p98: number | null;
  /** Null when Long Animation Frames are unavailable. */
  readonly longFrames: LongFrameSummary | null;
  /** The CPU slowdown applied, 1 when none was. */
  readonly cpuThrottle: number;
  /** What the run could not measure or apply, each with the reason. */
  readonly unavailable: readonly PerfUnavailable[];
}

function interactionKind(events: readonly string[]): string {
  if (events.some((name) => name.startsWith("key"))) return "keyboard";
  if (
    events.some(
      (name) =>
        name === "click" ||
        name.startsWith("pointer") ||
        name.startsWith("mouse"),
    )
  )
    return "click";
  return events[0] ?? "interaction";
}

// invariant: an interaction is timed by INP's rule.
// Groups Event Timing entries into interactions by interactionId,
// skipping entries with id 0 (moves, hovers). An interaction's
// duration is its longest entry's, INP's rule. Among the entries
// that share that entry's paint, its input delay is the first
// one's, its processing runs from the first handler start to the
// last handler end, and its presentation from there to the paint,
// as web-vitals attributes them. Slowest first.
export function groupInteractions(
  entries: readonly EventTimingEntry[],
): InteractionSample[] {
  const groups = new Map<number, EventTimingEntry[]>();
  for (const entry of entries) {
    if (entry.interactionId <= 0) continue;
    const group = groups.get(entry.interactionId);
    if (group) group.push(entry);
    else groups.set(entry.interactionId, [entry]);
  }
  const samples: InteractionSample[] = [];
  for (const [id, group] of groups) {
    const longest = group.reduce((a, b) => (b.duration > a.duration ? b : a));
    // Attribute only the entries that share the longest one's paint:
    // a keyup a frame after its keydown would count the idle gap.
    const paint = longest.startTime + longest.duration;
    const framed = group.filter(
      (e) => Math.abs(e.startTime + e.duration - paint) <= SAME_PAINT_MS,
    );
    const first = framed.reduce((a, b) => (b.startTime < a.startTime ? b : a));
    const handlersStart = Math.min(...framed.map((e) => e.processingStart));
    const handlersEnd = Math.max(...framed.map((e) => e.processingEnd));
    const events = [...new Set(group.map((entry) => entry.name))];
    const target =
      longest.target || group.find((entry) => entry.target)?.target || "";
    const kind = interactionKind(events);
    samples.push({
      id,
      name: target ? `${kind} on ${target}` : kind,
      events,
      duration: longest.duration,
      inputDelay: Math.max(0, first.processingStart - first.startTime),
      processing: Math.max(0, handlersEnd - handlersStart),
      presentation: Math.max(0, paint - handlersEnd),
    });
  }
  return samples.sort((a, b) => b.duration - a.duration || a.id - b.id);
}

export function summarizeLongFrames(
  frames: readonly LongFrameEntry[],
): LongFrameSummary {
  let worst: LongFrameEntry | null = null;
  let blocking = 0;
  for (const frame of frames) {
    blocking += frame.blockingDuration;
    if (worst === null || frame.duration > worst.duration) worst = frame;
  }
  return { count: frames.length, worst, blocking };
}

// Summarizes one run's readings: interactions grouped by id, one
// latency per counted interaction (those under the threshold at
// the threshold), the worst, INP's p98 estimate, and the long
// animation frames. What the page lacked stays null, never 0.
export function summarizeInteractions(
  readings: InteractionReadings,
  cpuThrottle = 1,
): InteractionReport {
  const unavailable = [...readings.unavailable];
  const longFrames =
    readings.frames === null ? null : summarizeLongFrames(readings.frames);
  if (readings.events === null) {
    return {
      kind: "interactions",
      interactions: [],
      count: readings.count,
      latencies: [],
      worst: null,
      p98: null,
      longFrames,
      cpuThrottle,
      unavailable,
    };
  }
  const interactions = groupInteractions(readings.events);
  const count = Math.max(readings.count, interactions.length);
  const latencies = interactions.map((sample) => sample.duration);
  while (latencies.length < count) latencies.push(PERF_EVENT_THRESHOLD_MS);
  const desc = [...latencies].sort((a, b) => b - a);
  const worst = desc[0] ?? null;
  const p98 =
    desc.length === 0
      ? null
      : (desc[Math.min(desc.length - 1, Math.floor(count / 50))] ?? null);
  return {
    kind: "interactions",
    interactions,
    count,
    latencies,
    worst,
    p98,
    longFrames,
    cpuThrottle,
    unavailable,
  };
}

function isInteractionReport(value: unknown): value is InteractionReport {
  return (
    isRecord(value) &&
    value["kind"] === "interactions" &&
    Array.isArray(value["latencies"]) &&
    Array.isArray(value["interactions"])
  );
}

// Installs the observers and the interaction counter on the page
// under window.__plautusInteractions. Runs in the page, so it is
// self-contained, and reads entry fields it may lack by name.
function installInteractionObservers(threshold: number): void {
  const key = "__plautusInteractions";
  const previous: unknown = Reflect.get(window, key);
  if (typeof previous === "object" && previous !== null) {
    const stop: unknown = Reflect.get(previous, "stop");
    if (typeof stop === "function") Reflect.apply(stop, previous, []);
  }
  const field = (entry: object, name: string): number => {
    const value: unknown = Reflect.get(entry, name);
    return typeof value === "number" ? value : 0;
  };
  const describe = (node: unknown): string => {
    if (!(node instanceof Element)) return "";
    const tag = node.tagName.toLowerCase();
    if (node.id) return `${tag}#${node.id}`;
    const parity = node.getAttribute("data-plautus");
    if (parity) return `${tag}[data-plautus="${parity}"]`;
    return tag;
  };
  const supported: readonly string[] =
    typeof PerformanceObserver === "undefined"
      ? []
      : (PerformanceObserver.supportedEntryTypes ?? []);
  const observers: PerformanceObserver[] = [];
  const unavailable: { what: string; reason: string }[] = [];
  let events: object[] | null = null;
  let frames: object[] | null = null;
  let count = 0;
  if (supported.includes("event")) {
    const kept: object[] = [];
    events = kept;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        kept.push({
          name: entry.name,
          interactionId: field(entry, "interactionId"),
          startTime: entry.startTime,
          duration: entry.duration,
          processingStart: field(entry, "processingStart"),
          processingEnd: field(entry, "processingEnd"),
          target: describe(Reflect.get(entry, "target")),
        });
      }
    });
    // compat: durationThreshold is in the Event Timing spec but not
    // in lib.dom, so the init type widens to carry it.
    const init: PerformanceObserverInit & { durationThreshold: number } = {
      type: "event",
      durationThreshold: threshold,
      buffered: false,
    };
    observer.observe(init);
    observers.push(observer);
  } else {
    unavailable.push({
      what: "event-timing",
      reason:
        'this browser has no Event Timing: PerformanceObserver.supportedEntryTypes lacks "event"',
    });
  }
  if (supported.includes("long-animation-frame")) {
    const kept: object[] = [];
    frames = kept;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        let script: string | null = null;
        let scriptDuration = 0;
        const scripts: unknown = Reflect.get(entry, "scripts");
        const items: readonly unknown[] = Array.isArray(scripts) ? scripts : [];
        for (const item of items) {
          if (typeof item !== "object" || item === null) continue;
          const duration = field(item, "duration");
          if (script === null || duration > scriptDuration) {
            const invoker: unknown = Reflect.get(item, "invoker");
            script = typeof invoker === "string" ? invoker : "";
            scriptDuration = duration;
          }
        }
        kept.push({
          startTime: entry.startTime,
          duration: entry.duration,
          blockingDuration: field(entry, "blockingDuration"),
          script,
          scriptDuration,
        });
      }
    });
    observer.observe({ type: "long-animation-frame", buffered: false });
    observers.push(observer);
  } else {
    unavailable.push({
      what: "long-animation-frame",
      reason:
        'this browser has no Long Animation Frames: PerformanceObserver.supportedEntryTypes lacks "long-animation-frame"',
    });
  }
  const onKey = (event: KeyboardEvent): void => {
    if (!event.repeat) count++;
  };
  const onPointer = (): void => {
    count++;
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("pointerdown", onPointer, true);
  Reflect.set(window, key, {
    seen: () => (events?.length ?? 0) + (frames?.length ?? 0),
    stop: () => {
      for (const observer of observers) observer.disconnect();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    },
    take: () => ({ events, frames, count, unavailable }),
  });
}

// Waits until entries stop landing (at least 4 frames, the last 3
// quiet, capped at the timeout), then stops the observers and
// returns the readings. Runs in the page, so it is self-contained.
// A frozen page's clock holds requestAnimationFrame, so it waits
// on the one freeze kept, as settlePage does.
async function collectInteractionReadings(timeout: number): Promise<unknown> {
  const key = "__plautusInteractions";
  const state: unknown = Reflect.get(window, key);
  if (typeof state !== "object" || state === null) {
    throw new Error("plautus: interaction observers missing");
  }
  const call = (name: string): unknown => {
    const fn: unknown = Reflect.get(state, name);
    return typeof fn === "function" ? Reflect.apply(fn, state, []) : undefined;
  };
  const kept: unknown = Reflect.get(window, "__plautusTimers");
  const keptFrame: unknown =
    typeof kept === "object" && kept !== null
      ? Reflect.get(kept, "requestAnimationFrame")
      : undefined;
  const frame = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (typeof keptFrame === "function") {
        Reflect.apply(keptFrame, undefined, [() => resolve()]);
      } else {
        requestAnimationFrame(() => resolve());
      }
    });
  const start = performance.now();
  let last = call("seen");
  let frames = 0;
  let quiet = 0;
  while (performance.now() - start < timeout) {
    await frame();
    frames++;
    const now = call("seen");
    if (now === last) quiet++;
    else quiet = 0;
    last = now;
    if (frames >= 4 && quiet >= 3) break;
  }
  call("stop");
  Reflect.deleteProperty(window, key);
  return call("take");
}

function numberAt(value: object, name: string): number {
  const read: unknown = Reflect.get(value, name);
  return typeof read === "number" && Number.isFinite(read) ? read : 0;
}

function stringAt(value: object, name: string): string {
  const read: unknown = Reflect.get(value, name);
  return typeof read === "string" ? read : "";
}

function recordsAt(value: object, name: string): object[] | null {
  const read: unknown = Reflect.get(value, name);
  if (!Array.isArray(read)) return null;
  return read.filter(
    (item: unknown): item is object =>
      typeof item === "object" && item !== null,
  );
}

const UNAVAILABLE_KINDS: readonly PerfUnavailable["what"][] = [
  "event-timing",
  "long-animation-frame",
  "cpu-throttle",
];

function unavailableKind(value: string): PerfUnavailable["what"] | null {
  return UNAVAILABLE_KINDS.find((kind) => kind === value) ?? null;
}

// The readings cross the page boundary untyped: a page that sent
// something else fails here, not deep in a summary.
function parseReadings(value: unknown): InteractionReadings {
  if (!isRecord(value)) {
    throw new Error("plautus: the page returned no interaction readings");
  }
  const events = recordsAt(value, "events")?.map((entry): EventTimingEntry => ({
    name: stringAt(entry, "name"),
    interactionId: numberAt(entry, "interactionId"),
    startTime: numberAt(entry, "startTime"),
    duration: numberAt(entry, "duration"),
    processingStart: numberAt(entry, "processingStart"),
    processingEnd: numberAt(entry, "processingEnd"),
    target: stringAt(entry, "target"),
  }));
  const frames = recordsAt(value, "frames")?.map((entry): LongFrameEntry => {
    const script: unknown = Reflect.get(entry, "script");
    return {
      startTime: numberAt(entry, "startTime"),
      duration: numberAt(entry, "duration"),
      blockingDuration: numberAt(entry, "blockingDuration"),
      script: typeof script === "string" ? script : null,
      scriptDuration: numberAt(entry, "scriptDuration"),
    };
  });
  const unavailable: PerfUnavailable[] = [];
  for (const item of recordsAt(value, "unavailable") ?? []) {
    const what = unavailableKind(stringAt(item, "what"));
    if (what !== null)
      unavailable.push({ what, reason: stringAt(item, "reason") });
  }
  return {
    events: events ?? null,
    frames: frames ?? null,
    count: numberAt(value, "count"),
    unavailable,
  };
}

function stepTarget(step: InteractionStep): string | undefined {
  return "click" in step ? step.click : step.target;
}

async function runStep(
  page: InteractionPage,
  step: InteractionStep,
): Promise<void> {
  const target = stepTarget(step);
  if (target === undefined) {
    if ("type" in step) await page.keyboard.type(step.type);
    else if ("press" in step) await page.keyboard.press(step.press);
    return;
  }
  const center = await page.evaluate(
    (arg: { selector: string; focus: boolean }) => {
      const el = document.querySelector(arg.selector);
      if (el === null) throw new Error(`no element matches ${arg.selector}`);
      el.scrollIntoView({ block: "center", inline: "center" });
      if (arg.focus && el instanceof HTMLElement) el.focus();
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    },
    { selector: target, focus: !("click" in step) },
  );
  if ("click" in step) await page.mouse.click(center.x, center.y);
  else if ("type" in step) await page.keyboard.type(step.type);
  else await page.keyboard.press(step.press);
}

async function startThrottle(
  page: InteractionPage,
  rate: number,
): Promise<{
  readonly session: InteractionCdpSession | null;
  readonly unavailable: PerfUnavailable | null;
}> {
  if (rate === 1) return { session: null, unavailable: null };
  if (page.context === undefined) {
    return {
      session: null,
      unavailable: {
        what: "cpu-throttle",
        reason: "the page has no context().newCDPSession",
      },
    };
  }
  try {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate });
    return { session, unavailable: null };
  } catch (error) {
    return {
      session: null,
      unavailable: {
        what: "cpu-throttle",
        reason: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

/**
 * Drives real input on the page, `page.mouse.click` at a target's
 * center and `page.keyboard.type` or `press` into a focused target,
 * and reads what the browser measured: Event Timing entries (over
 * 16 ms, grouped by interactionId) and Long Animation Frames. With
 * `cpuThrottle` it slows the main thread through CDP first and
 * resets the rate after, even when a step throws. WebKit has no
 * Event Timing, Long Animation Frames, or CDP; the report lists
 * each as unavailable with the reason.
 */
export async function sampleInteractions(
  page: InteractionPage,
  steps: readonly InteractionStep[],
  options: InteractionOptions = {},
): Promise<InteractionReport> {
  const rate = options.cpuThrottle ?? 1;
  if (!Number.isFinite(rate) || rate < 1) {
    throw new RangeError(`cpuThrottle must be 1 or more, got ${rate}`);
  }
  const throttle = await startThrottle(page, rate);
  try {
    await page.evaluate(installInteractionObservers, PERF_EVENT_THRESHOLD_MS);
    for (const step of steps) await runStep(page, step);
    const readings = parseReadings(
      await page.evaluate(collectInteractionReadings, PERF_FLUSH_TIMEOUT_MS),
    );
    const unavailable = throttle.unavailable
      ? [...readings.unavailable, throttle.unavailable]
      : readings.unavailable;
    return summarizeInteractions(
      { ...readings, unavailable },
      throttle.session === null ? 1 : rate,
    );
  } finally {
    if (throttle.session !== null) {
      await throttle.session.send("Emulation.setCPUThrottlingRate", {
        rate: 1,
      });
      await throttle.session.detach();
    }
  }
}

const ms = (value: number): string => `${sig(value)} ms`;

const UNAVAILABLE_LABEL: Readonly<Record<PerfUnavailable["what"], string>> = {
  "event-timing": "event timing",
  "long-animation-frame": "long frames",
  "cpu-throttle": "cpu throttle",
};

// A measure the browser can't take prints n/a and why, never 0, so a
// missing number never reads as a fast one.
function unavailableRows(paint: Paint, report: InteractionReport): string[][] {
  return report.unavailable.map((item) => [
    paint.bold(UNAVAILABLE_LABEL[item.what]),
    MISSING,
    paint.dim(item.reason),
  ]);
}

// A message names what a person did, `type in input#field`, since
// the report's `keyboard on` names the event family.
function interactionName(sample: InteractionSample): string {
  return sample.name
    .replace(/^keyboard on /, "type in ")
    .replace(/^(\S+) on /, "$1 ");
}

const INTERACTIONS_SHOWN = 3;

function interactionRows(
  paint: Paint,
  report: InteractionReport,
  perf: PerfReport | undefined,
): string[] {
  const shown = report.interactions.slice(0, INTERACTIONS_SHOWN);
  const rows = shown.map((sample) => [
    paint.bold(interactionName(sample)),
    ms(sample.duration),
    paint.dim(
      [
        `input ${sig(sample.inputDelay)}`,
        `handler ${sig(sample.processing)}`,
        `paint ${sig(sample.presentation)}`,
      ].join(SEPARATOR),
    ),
  ]);
  const more = report.interactions.length - shown.length;
  const under = report.count - report.interactions.length;
  if (perf !== undefined && report.count > 1) {
    const parts = [`median ${sig(perf.stats.median)}`];
    if (report.p98 !== null) parts.push(`p98 ${sig(report.p98)}`);
    if (more > 0) parts.push(`${count(more)} more not shown`);
    if (under > 0) {
      parts.push(`${count(under)} at most ${PERF_EVENT_THRESHOLD_MS} ms`);
    }
    rows.push([
      paint.bold(`p95 of ${count(report.count)}`),
      ms(perf.stats.p95),
      paint.dim(parts.join(SEPARATOR)),
    ]);
  }
  return aligned([...rows, ...unavailableRows(paint, report)], [1]);
}

// The long-frame line says where the main thread went, so it's the
// next thing to open after a slow interaction.
function longFrameLine(frames: LongFrameSummary | null): string[] {
  if (frames === null) return [];
  const worst = frames.worst;
  if (worst === null) return ["no long frames"];
  const where =
    worst.script === null
      ? ""
      : ` in ${worst.script || "an unnamed script"} (${ms(worst.scriptDuration)})`;
  return [
    `${plural(frames.count, "long frame")}, worst ${ms(worst.duration)}${where}${SEPARATOR}${ms(frames.blocking)} blocking`,
  ];
}

type Measure = "median" | "p95" | "long";

// Only the caps that broke go in the verdict, so it says what to fix,
// not the whole budget.
function brokenMeasures(report: PerfReport): Measure[] {
  const { stats, budget } = report;
  const broken: Measure[] = [];
  if (budget.maxMedian !== undefined && stats.median > budget.maxMedian) {
    broken.push("median");
  }
  if (budget.maxP95 !== undefined && stats.p95 > budget.maxP95) {
    broken.push("p95");
  }
  if (budget.maxLong !== undefined && stats.longFrames > budget.maxLong) {
    broken.push("long");
  }
  return broken;
}

function capText(budget: PerfBudget, measure: Measure): string | undefined {
  if (measure === "median" && budget.maxMedian !== undefined) {
    return `${ms(budget.maxMedian)} median`;
  }
  if (measure === "p95" && budget.maxP95 !== undefined) {
    return `${ms(budget.maxP95)} at p95`;
  }
  if (measure === "long" && budget.maxLong !== undefined) {
    return plural(budget.maxLong, "long frame");
  }
  return undefined;
}

function budgetText(budget: PerfBudget, measures: readonly Measure[]): string {
  const caps = measures.flatMap((measure) => capText(budget, measure) ?? []);
  return caps.length === 0 ? "no budget set" : `budget ${caps.join(", ")}`;
}

// The verdict already names each measure that broke, so the budget
// gives only the values, in the same order: `p95 83.4 ms · budget 60 ms`.
function capValue(budget: PerfBudget, measure: Measure): string {
  if (measure === "long") return count(budget.maxLong ?? 0);
  return ms((measure === "median" ? budget.maxMedian : budget.maxP95) ?? 0);
}

const ALL_MEASURES: readonly Measure[] = ["median", "p95", "long"];

function interactionFailure(
  paint: Paint,
  report: InteractionReport,
  perf: PerfReport,
): Failure {
  const worst = report.worst === null ? MISSING : ms(report.worst);
  const throttle =
    report.cpuThrottle === 1
      ? ""
      : `${SEPARATOR}${report.cpuThrottle}x CPU throttle`;
  const body = interactionRows(paint, report, perf);
  const footer = longFrameLine(report.longFrames);
  if (perf.pass) {
    return {
      mark: "pass",
      verdict: `Interactions within budget: worst ${worst}`,
      qualifier: `${budgetText(perf.budget, ALL_MEASURES)}${throttle}`,
      body,
      footer,
    };
  }
  return {
    verdict: `Interactions too slow: worst ${worst}`,
    qualifier: `${budgetText(perf.budget, brokenMeasures(perf))}${throttle}`,
    body,
    footer,
  };
}

// An interaction report with nothing to hold to the budget fails, so a
// browser without Event Timing, or steps that missed, can't pass.
function unmeasuredFailure(paint: Paint, report: InteractionReport): Failure {
  const body = aligned(unavailableRows(paint, report), [1]);
  if (report.unavailable.some((item) => item.what === "event-timing")) {
    return {
      verdict: "Can't measure interactions",
      qualifier: `${plural(report.count, "interaction")} counted`,
      body,
    };
  }
  return {
    verdict: "No interactions reached the page",
    body,
    footer: "check that the steps hit their targets",
  };
}

function interactionLatency(
  state: ExpectMatcherState,
  report: InteractionReport,
  budget: PerfBudget,
  hint: string,
): MatcherReturnType {
  const missing = report.unavailable.some(
    (item) => item.what === "event-timing",
  );
  if (missing || report.count === 0) {
    return {
      pass: state.isNot,
      name: "toLatency",
      actual: report,
      expected: budget,
      message: () => {
        const paint = messagePaint();
        return failureMessage(hint, unmeasuredFailure(paint, report), paint);
      },
    };
  }
  const perf = statsFor(report.latencies, budget);
  return {
    pass: perf.pass,
    name: "toLatency",
    expected: perf,
    actual: report,
    message: () => {
      const paint = messagePaint();
      return failureMessage(
        hint,
        interactionFailure(paint, report, perf),
        paint,
      );
    },
  };
}

type FramesKind = "toLatency" | "toScrollFrames";

const FRAMES_WORDS: Readonly<
  Record<FramesKind, { slow: string; within: string; row: string }>
> = {
  toLatency: {
    slow: "Latency too slow",
    within: "Latency within budget",
    row: "samples",
  },
  toScrollFrames: {
    slow: "Scroll too janky",
    within: "Scroll within budget",
    row: "frames",
  },
};

function measureText(stats: PerfStats, measure: Measure): string {
  if (measure === "median") return `median ${ms(stats.median)}`;
  if (measure === "p95") return `p95 ${ms(stats.p95)}`;
  return plural(stats.longFrames, "long frame");
}

// A budget can break on any of three measures, so the verdict names
// the ones that did and the row keeps the rest for comparison.
function framesFailure(
  paint: Paint,
  kind: FramesKind,
  report: PerfReport,
): Failure {
  const { stats, budget, longThreshold } = report;
  const words = FRAMES_WORDS[kind];
  const spread = joinParts(paint, [
    `median ${ms(stats.median)}`,
    `p95 ${ms(stats.p95)}`,
    `${count(stats.longFrames)} long, worst ${ms(stats.max)}`,
  ]);
  const body = nameRows(paint, [[words.row, spread]]);
  const over = `long is over ${ms(longThreshold)}`;
  const footer =
    kind === "toScrollFrames"
      ? `${count(Math.round(stats.mean * stats.count))} ms of scrolling, ${plural(stats.count, "frame")}${SEPARATOR}${over}`
      : `${plural(stats.count, "sample")}, mean ${ms(stats.mean)}${SEPARATOR}${over}`;
  if (report.pass) {
    return {
      mark: "pass",
      verdict: words.within,
      qualifier: budgetText(budget, ALL_MEASURES),
      body,
      footer,
    };
  }
  const broken = brokenMeasures(report);
  const [only] = broken;
  const qualifier =
    only !== undefined && broken.length === 1
      ? `budget ${capValue(budget, only)}`
      : `budget ${broken.map((measure) => capValue(budget, measure)).join(", ")}`;
  return {
    verdict: `${words.slow}: ${broken.map((measure) => measureText(stats, measure)).join(", ")}`,
    qualifier,
    body,
    footer,
  };
}

// No samples would pass every budget, so a sampler that never ran
// fails, with `.not` too.
function framesResult(
  state: ExpectMatcherState,
  kind: FramesKind,
  report: PerfReport,
  hint: string,
): MatcherReturnType {
  if (report.stats.count === 0) {
    return perfFailure(state, kind, hint, report, report.budget, {
      verdict: `No ${FRAMES_WORDS[kind].row} to hold to the budget`,
      footer: "check that the sampler ran",
    });
  }
  const { mean, median, p95 } = report.stats;
  if ([mean, median, p95].some(Number.isNaN)) {
    return perfFailure(state, kind, hint, report, report.budget, {
      verdict: `The ${FRAMES_WORDS[kind].row} hold NaN, not a time`,
      footer: "check what the sampler subtracted",
    });
  }
  return {
    pass: report.pass,
    name: kind,
    expected: report,
    actual: report,
    message: () => {
      const paint = messagePaint();
      return failureMessage(hint, framesFailure(paint, kind, report), paint);
    },
  };
}

// `.not` turns a pass into a failure, so it reports one there.
function perfFailure(
  state: ExpectMatcherState,
  kind: FramesKind,
  hint: string,
  received: unknown,
  budget: PerfBudget | undefined,
  failure: Failure,
): MatcherReturnType {
  return {
    pass: state.isNot,
    name: kind,
    actual: received,
    expected: budget,
    message: () => failureMessage(hint, failure),
  };
}

// A page that throws mid-sample still fails as a message, since a
// rejected matcher would print a stack instead of the reason.
function samplerFailure(
  state: ExpectMatcherState,
  kind: FramesKind,
  hint: string,
  received: unknown,
  budget: PerfBudget | undefined,
  error: unknown,
): MatcherReturnType {
  const reason = error instanceof Error ? error.message : String(error);
  return perfFailure(state, kind, hint, received, budget, {
    verdict:
      kind === "toLatency"
        ? "Couldn't sample latency"
        : "Couldn't sample scroll frames",
    body: reason
      .replace(/^plautus: /, "")
      .split("\n")
      .map((line) => `  ${line}`),
  });
}

function toLatency(
  this: ExpectMatcherState,
  received: unknown,
  budget?: PerfBudget,
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint("toLatency", "received", "budget", {
    isNot: this.isNot,
  });
  const b: PerfBudget = budget ?? DEFAULT_BUDGET;
  if (isInteractionReport(received)) {
    return interactionLatency(this, received, b, hint);
  }
  if (isNumericArray(received)) {
    return framesResult(this, "toLatency", statsFor(received, b), hint);
  }
  if (isPerfStats(received)) {
    return framesResult(this, "toLatency", checkBudget(received, b), hint);
  }
  if (isPerfPage(received)) {
    return sampleLatency(received, {}).then(
      (frames) => framesResult(this, "toLatency", statsFor(frames, b), hint),
      (error: unknown) =>
        samplerFailure(this, "toLatency", hint, received, budget, error),
    );
  }
  return perfFailure(this, "toLatency", hint, received, budget, {
    verdict:
      "Received isn't a page, samples, a perf summary, or an interaction report",
    footer: "expect(await sampleInteractions(page, steps)).toLatency()",
  });
}

function toScrollFrames(
  this: ExpectMatcherState,
  received: unknown,
  budget?: PerfBudget,
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint("toScrollFrames", "received", "budget", {
    isNot: this.isNot,
  });
  const b: PerfBudget = budget ?? DEFAULT_BUDGET;
  if (isNumericArray(received)) {
    return framesResult(this, "toScrollFrames", statsFor(received, b), hint);
  }
  if (isPerfStats(received)) {
    return framesResult(this, "toScrollFrames", checkBudget(received, b), hint);
  }
  if (isPerfPage(received)) {
    return sampleScrollFrames(received, {}).then(
      (frames) =>
        framesResult(this, "toScrollFrames", statsFor(frames, b), hint),
      (error: unknown) =>
        samplerFailure(this, "toScrollFrames", hint, received, budget, error),
    );
  }
  return perfFailure(this, "toScrollFrames", hint, received, budget, {
    verdict: "Received isn't a page, frame samples, or a perf summary",
    footer: "expect(page).toScrollFrames({ maxP95: 60 })",
  });
}

/**
 * `toLatency` and `toScrollFrames`, for `expect.extend(perfMatchers)`:
 * a page, samples or a summary against median, p95 and long-frame
 * budgets. `toLatency` also takes `sampleInteractions`' report, and
 * names the slowest interactions when it fails.
 */
export const perfMatchers: {
  /**
   * Holds interaction latency to a budget. A page is sampled with
   * `sampleLatency`; samples, a `summarizeFrames` summary or
   * `sampleInteractions`' report are read as they are, and a failing
   * report names its slowest interactions. With no budget the median
   * stays at most 50 ms and the p95 100 ms, with at most 5
   * long frames.
   *
   * ```ts
   * await expect(await sampleInteractions(page, steps)).toLatency();
   * ```
   */
  readonly toLatency: typeof toLatency;
  /**
   * Holds scrolling to a budget. A page is scrolled top to bottom with
   * `sampleScrollFrames`; samples or a summary are read as they are.
   * With no budget it holds `toLatency`'s.
   *
   * ```ts
   * await expect(page).toScrollFrames({ maxP95: 60 });
   * ```
   */
  readonly toScrollFrames: typeof toScrollFrames;
} = { toLatency, toScrollFrames };
