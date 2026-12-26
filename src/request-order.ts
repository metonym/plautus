// Parity request order: a 512-entry ring buffer that records
// network requests in the order a page sends them, so a fast
// typing race that reorders /intent fetches fails loudly.
// The buffer never grows past its capacity: once full, each
// push overwrites the oldest entry, so a long run keeps only
// the last 512 requests in send order. A second log records
// responses in the order they reach the page, so a delayed
// earlier response that overwrites a later one's render fails
// too: the race fast typing really loses.

import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import {
  count,
  type Failure,
  failureMessage,
  messagePaint,
  type Paint,
} from "./message.ts";
import type { SendOnceOptions } from "./send-once.ts";
import { aligned, MEASURE, plural, textWidth } from "./terminal.ts";

// The ring buffer wraps past this, so a long run keeps only the
// latest requests.
export const REQUEST_ORDER_CAPACITY = 512;

/** One request as the page sent it. */
export interface RequestOrderEntry {
  /** The request's full URL. */
  readonly url: string;
  /** The HTTP method; `push` defaults it to `GET`. */
  readonly method: string;
  /** Milliseconds from `performance.now()` when pushed. */
  readonly at: number;
  /** Monotonic send index, first request 0. */
  readonly order: number;
}

/** Options for a request order log and a comparison. */
export interface RequestOrderOptions {
  /** Capacity of a new log. Default 512. */
  readonly capacity?: number;
  /** Keep only requests whose URL contains or matches this. */
  readonly filter?: string | RegExp;
}

/** What a request order comparison found. */
export interface RequestOrderReport {
  /**
   * The matching requests' paths in send order, or against expected
   * seqs, each path's seq as a string, `-1` where it names none.
   */
  readonly actual: readonly string[];
  /** The expected paths or seqs, as strings. */
  readonly expected: readonly string[];
  /** Whether `actual` equals `expected` in count and order. */
  readonly pass: boolean;
  /** Expected requests checked. */
  readonly count: number;
  /** Requests the log's ring overwrote before the comparison. */
  readonly dropped: number;
}

/** A log of requests in send order, capped at its capacity. */
export interface RequestOrderLog {
  /** Adds a request, `GET` by default; once full, drops the oldest. */
  push(url: string, method?: string): void;
  /** The requests held, in send order. */
  entries(): readonly RequestOrderEntry[];
  /** The URLs of the requests held, in send order. */
  urls(): readonly string[];
  /** Empties the log and restarts `order` and `dropped` at 0. */
  clear(): void;
  /** Requests held now, at most `capacity`. */
  readonly size: number;
  /** The most requests the log holds. */
  readonly capacity: number;
  /** Requests overwritten since the last clear, once the ring wrapped. */
  readonly dropped: number;
}

/** The slice of a page a request order log needs: `request` events. */
export interface RequestOrderPage {
  on(
    event: "request",
    listener: (request: { url(): string; method(): string }) => unknown,
  ): unknown;
  off?(
    event: "request",
    listener: (request: { url(): string; method(): string }) => unknown,
  ): unknown;
  removeListener?(
    event: "request",
    listener: (request: { url(): string; method(): string }) => unknown,
  ): unknown;
}

// A fixed ring: once full, each push overwrites the oldest item, so it
// holds the last `capacity` items in push order and counts the rest.
interface Ring<T> {
  push(make: (order: number) => T): void;
  items(): T[];
  clear(): void;
  readonly size: number;
  readonly dropped: number;
}

function createRing<T>(capacity: number, what: string): Ring<T> {
  if (!Number.isInteger(capacity) || capacity <= 0) {
    throw new Error(
      `plautus: ${what} order capacity must be positive, got ${capacity}`,
    );
  }
  const buffer: (T | undefined)[] = Array.from(
    { length: capacity },
    () => undefined,
  );
  let head = 0;
  let count = 0;
  let order = 0;
  return {
    get size(): number {
      return count;
    },
    get dropped(): number {
      return order - count;
    },
    push(make: (order: number) => T): void {
      buffer[head] = make(order);
      order++;
      head = (head + 1) % capacity;
      if (count < capacity) count++;
    },
    items(): T[] {
      const out: T[] = [];
      for (let i = 0; i < count; i++) {
        const item = buffer[(head - count + i + capacity) % capacity];
        if (item !== undefined) out.push(item);
      }
      return out;
    },
    clear(): void {
      head = 0;
      count = 0;
      order = 0;
      buffer.fill(undefined);
    },
  };
}

/**
 * Creates a ring buffer of `capacity` entries. Each `push`
 * records one request; once the buffer is full the oldest
 * entry is overwritten, so `size` never passes `capacity`
 * and `entries()` is always the last `size` requests in
 * send order. The capacity defaults to 512.
 */
export function createRequestOrderLog(
  capacity: number = REQUEST_ORDER_CAPACITY,
): RequestOrderLog {
  const ring = createRing<RequestOrderEntry>(capacity, "request");
  return {
    get size(): number {
      return ring.size;
    },
    get capacity(): number {
      return capacity;
    },
    get dropped(): number {
      return ring.dropped;
    },
    push(url: string, method: string = "GET"): void {
      ring.push((order) => ({ url, method, at: performance.now(), order }));
    },
    entries(): readonly RequestOrderEntry[] {
      return ring.items();
    },
    urls(): readonly string[] {
      return ring.items().map((entry) => entry.url);
    },
    clear(): void {
      ring.clear();
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRequestOrderLog(value: unknown): value is RequestOrderLog {
  return (
    isRecord(value) &&
    typeof value["push"] === "function" &&
    typeof value["entries"] === "function" &&
    typeof value["urls"] === "function"
  );
}

function isRequestOrderEntry(value: unknown): value is RequestOrderEntry {
  return (
    isRecord(value) &&
    typeof value["url"] === "string" &&
    typeof value["method"] === "string"
  );
}

function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isNumberArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "number")
  );
}

function isEntryArray(value: unknown): value is readonly RequestOrderEntry[] {
  return Array.isArray(value) && value.every(isRequestOrderEntry);
}

/**
 * Reads the integer a URL names as `seq`, as in
 * `/intent?seq=N`. Returns undefined when the URL
 * names no sequence.
 */
export function extractSeq(url: string): number | undefined {
  const match = /[?&]seq=(\d+)/.exec(url);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function requestPath(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

// A `g` or `y` regex keeps `lastIndex` between `test` calls, so
// reused across URLs it skips every other match; a copy without
// those flags tests each URL from its start.
function urlMatcher(
  filter: string | RegExp | undefined,
): (url: string) => boolean {
  if (filter === undefined) return () => true;
  if (typeof filter === "string") return (url) => url.includes(filter);
  const pattern = new RegExp(filter.source, filter.flags.replace(/[gy]/g, ""));
  return (url) => pattern.test(url);
}

function filteredUrls(
  urls: readonly string[],
  filter: string | RegExp | undefined,
): readonly string[] {
  return filter === undefined ? urls : urls.filter(urlMatcher(filter));
}

function urlsFromReceived(received: unknown): readonly string[] | undefined {
  if (isRequestOrderLog(received)) {
    return received.urls();
  }
  if (isStringArray(received)) {
    return received;
  }
  if (isEntryArray(received)) {
    const out: string[] = [];
    for (const entry of received) {
      out.push(entry.url);
    }
    return out;
  }
  if (isNumberArray(received)) {
    const out: string[] = [];
    for (const value of received) {
      out.push(String(value));
    }
    return out;
  }
  return undefined;
}

/**
 * Compares a request order against an expected order. The
 * actual order is the send order of the log, entries, or
 * URLs, filtered by `filter` when given, then read as
 * paths so a full URL matches its `/intent?seq=N` path.
 * The expected order is either the same paths in order, or
 * the `seq` numbers in order, which are extracted from the
 * actual URLs. The report passes only on an exact
 * sequence match in count and order.
 */
export function compareRequestOrder(
  actual: readonly string[] | readonly RequestOrderEntry[] | RequestOrderLog,
  expected: readonly string[] | readonly number[],
  options: RequestOrderOptions = {},
): RequestOrderReport {
  const rawUrls: readonly string[] = isRequestOrderLog(actual)
    ? actual.urls()
    : isEntryArray(actual)
      ? actual.map((entry) => entry.url)
      : isStringArray(actual)
        ? actual
        : [];
  const filtered = filteredUrls(rawUrls, options.filter).map(requestPath);
  const count = expected.length;
  const dropped = isRequestOrderLog(actual) ? actual.dropped : 0;
  if (isNumberArray(expected)) {
    const seqs: number[] = [];
    for (const url of filtered) {
      const seq = extractSeq(url);
      if (seq !== undefined) {
        seqs.push(seq);
      } else {
        seqs.push(-1);
      }
    }
    const passSeq =
      seqs.length === count &&
      seqs.every((seq, index) => seq === expected[index]);
    const expectedStrings: string[] = [];
    for (const value of expected) {
      expectedStrings.push(String(value));
    }
    const actualStrings: string[] = [];
    for (const seq of seqs) {
      actualStrings.push(String(seq));
    }
    return {
      actual: actualStrings,
      expected: expectedStrings,
      pass: passSeq,
      count,
      dropped,
    };
  }
  const pass =
    filtered.length === count &&
    filtered.every((url, index) => url === expected[index]);
  return {
    actual: filtered,
    expected,
    pass,
    count,
    dropped,
  };
}

/**
 * Attaches a ring buffer to a page's `request` events and
 * returns the log plus a `stop` that detaches. Options
 * set the capacity (default 512) and a `filter` that keeps
 * only matching URLs in the log. Fast typing that fires
 * many intents leaves them in send order here.
 */
export function startRequestOrder(
  page: RequestOrderPage,
  options: RequestOrderOptions = {},
): { log: RequestOrderLog; stop(): void } {
  const log = createRequestOrderLog(options.capacity ?? REQUEST_ORDER_CAPACITY);
  const matches = urlMatcher(options.filter);
  const listener = (request: { url(): string; method(): string }): void => {
    const url = request.url();
    if (matches(url)) log.push(url, request.method());
  };
  page.on("request", listener);
  return {
    log,
    stop(): void {
      if (typeof page.off === "function") {
        page.off("request", listener);
      } else if (typeof page.removeListener === "function") {
        page.removeListener("request", listener);
      }
    },
  };
}

/** One response as it reached the page. */
export interface ResponseOrderEntry {
  /** The response's full URL. */
  readonly url: string;
  /** The sequence the URL names, or undefined when it names none. */
  readonly seq: number | undefined;
  /** The HTTP status; `push` defaults it to 200. */
  readonly status: number;
  /** Milliseconds from `performance.now()` when pushed. */
  readonly at: number;
  /** Monotonic arrival index, first response 0. */
  readonly order: number;
}

/** Reads the sequence a URL names; `extractSeq` by default. */
export type SeqReader = (url: string) => number | undefined;

/** Options for a response order log attached to a page. */
export interface ResponseOrderOptions extends RequestOrderOptions {
  /** Reads each response URL's sequence. Default `extractSeq`. */
  readonly seq?: SeqReader;
}

/** A log of responses in arrival order, capped at its capacity. */
export interface ResponseOrderLog {
  /** Adds a response, status 200 by default; once full, drops the oldest. */
  push(url: string, status?: number): void;
  /** The responses held, in arrival order. */
  entries(): readonly ResponseOrderEntry[];
  /** The sequences in arrival order, skipping URLs that name none. */
  seqs(): readonly number[];
  /** Empties the log and restarts `order` and `dropped` at 0. */
  clear(): void;
  /** Responses held now, at most `capacity`. */
  readonly size: number;
  /** The most responses the log holds. */
  readonly capacity: number;
  /** Responses overwritten since the last clear, once the ring wrapped. */
  readonly dropped: number;
}

/**
 * Creates a ring buffer of `capacity` responses (default 512)
 * that records each response's arrival order and the sequence
 * `seq` reads from its URL (default `extractSeq`).
 */
export function createResponseOrderLog(
  capacity: number = REQUEST_ORDER_CAPACITY,
  seq: SeqReader = extractSeq,
): ResponseOrderLog {
  const ring = createRing<ResponseOrderEntry>(capacity, "response");
  return {
    get size(): number {
      return ring.size;
    },
    get capacity(): number {
      return capacity;
    },
    get dropped(): number {
      return ring.dropped;
    },
    push(url: string, status: number = 200): void {
      const at = performance.now();
      ring.push((order) => ({ url, seq: seq(url), status, at, order }));
    },
    entries(): readonly ResponseOrderEntry[] {
      return ring.items();
    },
    seqs(): readonly number[] {
      const out: number[] = [];
      for (const entry of ring.items()) {
        if (entry.seq !== undefined) out.push(entry.seq);
      }
      return out;
    },
    clear(): void {
      ring.clear();
    },
  };
}

type NetworkListener = (request: { url(): string }) => unknown;
type ResponseListener = (response: {
  url(): string;
  status(): number;
}) => unknown;

/**
 * The slice of a page a response order log needs: `request`,
 * `response`, `requestfinished`, and `requestfailed` events.
 */
export interface ResponseOrderPage {
  on(event: "response", listener: ResponseListener): unknown;
  on(
    event: "request" | "requestfinished" | "requestfailed",
    listener: NetworkListener,
  ): unknown;
  off?(event: "response", listener: ResponseListener): unknown;
  off?(
    event: "request" | "requestfinished" | "requestfailed",
    listener: NetworkListener,
  ): unknown;
}

/** A response order log attached to a page. */
export interface ResponseOrder {
  /** The matching responses, in the order they reached the page. */
  readonly log: ResponseOrderLog;
  /** Matching requests sent whose body hasn't finished or failed. */
  readonly pending: number;
  /**
   * Resolves true once no matching request is pending, or
   * false when `timeoutMs` passes first.
   */
  idle(timeoutMs: number): Promise<boolean>;
  /** Removes the page listeners, when the page has `off`. */
  stop(): void;
}

/**
 * Attaches a response order log to a page's `response` events,
 * in the order responses reached the page, and counts the
 * matching requests still in flight, so a check can wait for
 * every body before it reads what the page rendered. Options
 * set the capacity (default 512), a `filter` on URLs, and the
 * `seq` reader (default `extractSeq`).
 */
export function startResponseOrder(
  page: ResponseOrderPage,
  options: ResponseOrderOptions = {},
): ResponseOrder {
  const log = createResponseOrderLog(
    options.capacity ?? REQUEST_ORDER_CAPACITY,
    options.seq ?? extractSeq,
  );
  const matches = urlMatcher(options.filter);
  const inFlight = new Set<object>();
  let waiters: (() => void)[] = [];
  const settle = (request: { url(): string }): void => {
    if (!inFlight.delete(request) || inFlight.size > 0) return;
    const ready = waiters;
    waiters = [];
    for (const wake of ready) wake();
  };
  const onRequest: NetworkListener = (request) => {
    if (matches(request.url())) inFlight.add(request);
  };
  const onResponse: ResponseListener = (response) => {
    const url = response.url();
    if (matches(url)) log.push(url, response.status());
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfinished", settle);
  page.on("requestfailed", settle);
  return {
    log,
    get pending(): number {
      return inFlight.size;
    },
    idle(timeoutMs: number): Promise<boolean> {
      if (inFlight.size === 0) return Promise.resolve(true);
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const timer = setTimeout(() => resolve(false), timeoutMs);
      waiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
      return promise;
    },
    stop(): void {
      if (typeof page.off !== "function") return;
      page.off("request", onRequest);
      page.off("response", onResponse);
      page.off("requestfinished", settle);
      page.off("requestfailed", settle);
    },
  };
}

export const RENDERED_SEQ_ATTRIBUTE = "data-plautus-seq";

/** The slice of a page that reading a rendered sequence needs. */
export interface RenderedSeqPage {
  evaluate<R, A = undefined>(
    fn: ((arg: A) => R) | string,
    arg?: A,
  ): Promise<Awaited<R>>;
}

/** Options for `toRenderLatestResponse`. */
export interface RenderedSeqOptions {
  /**
   * Reads the sequence the page rendered, after two frames.
   * Default `readRenderedSeq`: the first `[data-plautus-seq]`.
   */
  readonly read?: (
    page: RenderedSeqPage,
  ) => number | undefined | Promise<number | undefined>;
  /** How long to wait for pending responses. Default the expect's. */
  readonly timeout?: number;
}

function parseSeq(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isInteger(value) ? value : undefined;
  }
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    return undefined;
  }
  return Number(value.trim());
}

/**
 * Reads the sequence the page rendered from the first element
 * with a `data-plautus-seq` attribute, after two animation
 * frames so a render queued by the last response lands first.
 * Undefined when no element names an integer.
 */
export async function readRenderedSeq(
  page: RenderedSeqPage,
): Promise<number | undefined> {
  await nextFrames(page);
  const value = await page.evaluate(
    (attribute: string): string | null =>
      document.querySelector(`[${attribute}]`)?.getAttribute(attribute) ?? null,
    RENDERED_SEQ_ATTRIBUTE,
  );
  return parseSeq(value);
}

// Two frames. A frozen page's clock holds requestAnimationFrame, so it
// waits on the one freeze kept, as settlePage does.
async function nextFrames(page: RenderedSeqPage): Promise<void> {
  await page.evaluate(async (): Promise<void> => {
    const kept: unknown = Reflect.get(window, "__plautusTimers");
    const keptFrame: unknown =
      typeof kept === "object" && kept !== null
        ? Reflect.get(kept, "requestAnimationFrame")
        : undefined;
    const frame = (): Promise<void> =>
      new Promise((resolve) => {
        const done = (): void => resolve();
        if (typeof keptFrame === "function") {
          Reflect.apply(keptFrame, undefined, [done]);
        } else {
          requestAnimationFrame(done);
        }
      });
    await frame();
    await frame();
  });
}

/** What a rendered response check found. */
export interface RenderedResponseReport {
  /** The sequences in arrival order. */
  readonly arrivals: readonly number[];
  /** The sequence the page shows, or undefined when it shows none. */
  readonly rendered: number | undefined;
  /** The highest sequence whose response arrived. */
  readonly latest: number | undefined;
  /** Whether a response arrived and `rendered` is `latest`. */
  readonly pass: boolean;
  /** Sequences that arrived after a higher one, in arrival order. */
  readonly stale: readonly number[];
  /** Responses the log's ring overwrote before the check. */
  readonly dropped: number;
}

function isResponseOrderLog(value: unknown): value is ResponseOrderLog {
  return (
    isRecord(value) &&
    typeof value["push"] === "function" &&
    typeof value["entries"] === "function" &&
    typeof value["seqs"] === "function"
  );
}

function isResponseOrder(value: unknown): value is ResponseOrder {
  return (
    isRecord(value) &&
    isResponseOrderLog(value["log"]) &&
    typeof value["idle"] === "function"
  );
}

function isResponseEntryArray(
  value: unknown,
): value is readonly ResponseOrderEntry[] {
  return (
    Array.isArray(value) &&
    value.every((item) => isRecord(item) && typeof item["url"] === "string")
  );
}

function arrivalSeqs(
  arrivals:
    ResponseOrderLog | readonly ResponseOrderEntry[] | readonly number[],
): readonly number[] {
  if (isResponseOrderLog(arrivals)) return arrivals.seqs();
  if (isNumberArray(arrivals)) return arrivals;
  const out: number[] = [];
  for (const entry of arrivals) {
    if (entry.seq !== undefined) out.push(entry.seq);
  }
  return out;
}

/**
 * Holds what a page rendered to the responses it got: passes
 * only when the rendered sequence is the highest sequence whose
 * response arrived. A delayed earlier response that lands after
 * a later one and overwrites it fails, as does a page that shows
 * no sequence or a log with no responses. Arrivals are a log,
 * its entries, or the sequences in arrival order.
 */
export function compareRenderedResponse(
  arrivals:
    ResponseOrderLog | readonly ResponseOrderEntry[] | readonly number[],
  rendered: number | undefined,
): RenderedResponseReport {
  const seqs = arrivalSeqs(arrivals);
  const stale: number[] = [];
  let latest: number | undefined;
  for (const seq of seqs) {
    if (latest !== undefined && seq < latest) stale.push(seq);
    if (latest === undefined || seq > latest) latest = seq;
  }
  return {
    arrivals: seqs,
    rendered,
    latest,
    pass: latest !== undefined && rendered === latest,
    stale,
    dropped: isResponseOrderLog(arrivals) ? arrivals.dropped : 0,
  };
}

// The offending cells are kept apart from the values, so a row paints
// them red on a terminal and prints them alike when plain.
interface ValueRow {
  readonly label: string;
  readonly cells: readonly string[];
  readonly bad?: ReadonlySet<number>;
}

// Rows of values that share columns, so `sent` and `expected` line up
// value by value. A row past 80 columns is cut, never wrapped: it keeps
// the values around `focus`, the one that broke, and as many from the
// start as fit, with `…` for each gap and a count of the rest.
function valueRows(
  paint: Paint,
  rows: readonly ValueRow[],
  focus: number,
): string[] {
  const n = Math.max(0, ...rows.map((row) => row.cells.length));
  const render = (kept: readonly number[]): string[] => {
    const right: number[] = [];
    const table = rows.map((row) => {
      if (row.cells.length === 0) {
        return [paint.dim(row.label), paint.dim("none")];
      }
      const out = [paint.dim(row.label)];
      let last = -1;
      for (const i of kept) {
        if (i > last + 1) {
          out.push(row.cells.length > last + 1 ? paint.dim("…") : "");
        }
        right.push(out.length);
        const cell = row.cells[i] ?? "";
        out.push(row.bad?.has(i) === true ? paint.bad(cell) : cell);
        last = i;
      }
      const rest = row.cells.length - last - 1;
      if (rest > 0) out.push(paint.dim(`… ${count(rest)} more`));
      return out;
    });
    return aligned(table, right);
  };
  const fits = (kept: readonly number[]): boolean =>
    render(kept).every((line) => textWidth(line) <= MEASURE);
  const every = Array.from({ length: n }, (_, i) => i);
  if (fits(every)) return render(every);
  const at = Math.min(Math.max(0, focus), n - 1);
  const kept = new Set([at]);
  const candidates = [at - 1, at + 1, ...every, ...every.slice(at + 2)];
  for (const i of candidates) {
    if (i < 0 || i >= n || kept.has(i)) continue;
    const next = [...kept, i].sort((a, b) => a - b);
    if (!fits(next)) break;
    kept.add(i);
  }
  return render([...kept].sort((a, b) => a - b));
}

const ARRIVED = "arrived";
const DROP_STALE = "drop a response older than the one shown";

// A footer is indented two columns and never wraps, so a cause and its
// fix that don't fit 80 columns together take a line each.
function fitLine(cause: string, fix: string): string[] {
  const line = `${cause}; ${fix}`;
  return textWidth(line) <= MEASURE - 2 ? [line] : [cause, fix];
}

function arrivedRow(report: RenderedResponseReport, bad: number): ValueRow {
  return {
    label: ARRIVED,
    cells: report.arrivals.map(String),
    bad: new Set(bad < 0 ? [] : [bad]),
  };
}

// What the log lost or never saw, as footer lines: a wrapped ring and
// requests still in flight at the timeout both make a read suspect.
function responseNotes(
  report: RenderedResponseReport,
  pending: number,
): string[] {
  const notes: string[] = [];
  if (report.dropped > 0) {
    notes.push(
      `${plural(report.dropped, "earlier response")} dropped when the log wrapped; raise capacity`,
    );
  }
  if (pending > 0) {
    notes.push(`${plural(pending, "request")} still in flight at the timeout`);
  }
  return notes;
}

// Which response the page shows against the latest that arrived, and
// why: never arrived, rendered before the latest, or arrived after it
// and overwrote it.
function renderedFailure(
  report: RenderedResponseReport,
  paint: Paint,
  pending: number,
): Failure {
  const { arrivals, rendered, latest } = report;
  const notes = responseNotes(report, pending);
  if (latest === undefined) {
    return {
      verdict: "No responses arrived",
      qualifier:
        rendered === undefined
          ? "page shows no seq"
          : `page shows response ${rendered}`,
      footer: [
        ...notes,
        "start the response log before the page sends, and check its filter",
      ],
    };
  }
  const row = (bad: number): string[] =>
    valueRows(paint, [arrivedRow(report, bad)], bad < 0 ? 0 : bad);
  if (rendered === undefined) {
    return {
      verdict: "Page shows no response seq",
      qualifier: `latest is ${latest}`,
      body: row(-1),
      footer: [
        ...notes,
        `set ${RENDERED_SEQ_ATTRIBUTE} on the rendering element, or pass read`,
      ],
    };
  }
  if (rendered === latest) {
    const stale = report.stale;
    return {
      mark: "pass",
      verdict: `Page shows the latest response, ${latest}`,
      qualifier:
        stale.length === 0
          ? "responses arrived in order"
          : `stale ${stale.join(", ")} arrived late, ignored`,
      body: row(-1),
      footer: notes,
    };
  }
  const at = arrivals.lastIndexOf(rendered);
  if (at < 0) {
    return {
      verdict: `Page shows response ${rendered}, which never arrived`,
      qualifier: `latest is ${latest}`,
      body: row(-1),
      footer: notes,
    };
  }
  let higher: number | undefined;
  for (const seq of arrivals.slice(0, at)) {
    if (seq > rendered && (higher === undefined || seq > higher)) higher = seq;
  }
  const verdict = `Page shows response ${rendered}, not the latest, ${latest}`;
  if (higher === undefined) {
    return {
      verdict,
      body: row(at),
      footer: [
        ...notes,
        `response ${latest} arrived after ${rendered} and never rendered`,
      ],
    };
  }
  const overwrote =
    at === arrivals.length - 1
      ? `arrived last and overwrote ${higher}`
      : `arrived after ${higher} and overwrote it`;
  return {
    verdict,
    body: row(at),
    footer: [
      ...notes,
      ...fitLine(`response ${rendered} ${overwrote}`, DROP_STALE),
    ],
  };
}

function renderedMessage(
  report: RenderedResponseReport,
  hint: string,
  pending: number,
): string {
  const paint = messagePaint();
  return failureMessage(hint, renderedFailure(report, paint, pending), paint);
}

function isRenderedSeqPage(value: unknown): value is RenderedSeqPage {
  return isRecord(value) && typeof value["evaluate"] === "function";
}

// Waits for the matching bodies still in flight, since one may yet
// render, then reads the seq the page rendered, or takes the one given.
async function readRenderedAfter(
  received: RenderedSeqPage | number | null | undefined,
  attached: ResponseOrder | undefined,
  options: RenderedSeqOptions,
  timeoutMs: number,
): Promise<number | undefined> {
  if (attached !== undefined) await attached.idle(timeoutMs);
  if (!isRenderedSeqPage(received)) return parseSeq(received);
  if (options.read === undefined) return readRenderedSeq(received);
  await nextFrames(received);
  return parseSeq(await options.read(received));
}

function toRenderLatestResponse(
  this: ExpectMatcherState,
  received: unknown,
  responses:
    | ResponseOrder
    | ResponseOrderLog
    | readonly ResponseOrderEntry[]
    | readonly number[],
  options: RenderedSeqOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(
    "toRenderLatestResponse",
    "received",
    "responses",
    { isNot: this.isNot },
  );
  const usage = (verdict: string): MatcherReturnType =>
    usageFailure(this, "toRenderLatestResponse", hint, received, responses, {
      verdict,
      footer:
        "pass startResponseOrder(page), its log, its entries, or the seqs",
    });
  const attached = isResponseOrder(responses) ? responses : undefined;
  const arrivals = attached?.log ?? responses;
  if (
    !isResponseOrderLog(arrivals) &&
    !isNumberArray(arrivals) &&
    !isResponseEntryArray(arrivals)
  ) {
    return usage("Responses aren't a response log, its entries, or seqs");
  }
  if (
    !isRenderedSeqPage(received) &&
    typeof received !== "number" &&
    received != null
  ) {
    return usage("Received isn't a page or a rendered seq");
  }
  const result = (rendered: number | undefined): MatcherReturnType => {
    const report = compareRenderedResponse(arrivals, rendered);
    const pending = attached?.pending ?? 0;
    return {
      pass: report.pass,
      name: "toRenderLatestResponse",
      expected: report.latest,
      actual: report.rendered,
      message: () => renderedMessage(report, hint, pending),
    };
  };
  if (attached === undefined && !isRenderedSeqPage(received)) {
    return result(parseSeq(received));
  }
  return readRenderedAfter(
    received,
    attached,
    options,
    options.timeout ?? this.timeout,
  ).then(result);
}

// The values a row shows: seqs when the expected order is seqs, or when
// every path names one in the same place, so `/intent?seq=N` reads as
// `1  2  3`; otherwise the paths as they are.
function requestCells(
  report: RequestOrderReport,
  numeric: boolean,
): { actual: string[]; expected: string[]; template?: string } {
  if (numeric) {
    return {
      actual: report.actual.map((seq) => (seq === "-1" ? "?" : seq)),
      expected: [...report.expected],
    };
  }
  const all = [...report.actual, ...report.expected];
  const templates = new Set(
    all.map((path) => path.replace(/([?&]seq=)\d+/, "$1N")),
  );
  const [template] = templates;
  if (
    all.length === 0 ||
    templates.size !== 1 ||
    template === undefined ||
    all.some((path) => extractSeq(path) === undefined)
  ) {
    return { actual: [...report.actual], expected: [...report.expected] };
  }
  const seqOf = (path: string): string => String(extractSeq(path));
  return {
    actual: report.actual.map(seqOf),
    expected: report.expected.map(seqOf),
    template,
  };
}

function requestFailure(
  report: RequestOrderReport,
  numeric: boolean,
  paint: Paint,
): Failure {
  const cells = requestCells(report, numeric);
  const length = Math.max(cells.actual.length, cells.expected.length);
  const moved = new Set<number>();
  for (let i = 0; i < length; i++) {
    if (cells.actual[i] !== cells.expected[i]) moved.add(i);
  }
  const [first = 0] = moved;
  const body = valueRows(
    paint,
    [
      { label: "sent", cells: cells.actual, bad: moved },
      { label: "expected", cells: cells.expected },
    ],
    first,
  );
  const footer: string[] = [];
  if (report.dropped > 0) {
    footer.push(
      `${plural(report.dropped, "earlier request")} dropped when the log wrapped; raise capacity`,
    );
  }
  if (cells.actual.includes("?")) {
    footer.push("? is a request whose URL names no seq");
  }
  const qualifier =
    cells.template === undefined
      ? {}
      : { qualifier: `seq in ${cells.template}` };
  const n = report.count;
  if (report.pass) {
    return {
      mark: "pass",
      verdict: `Requests in order: ${count(n)} of ${count(n)}`,
      ...qualifier,
      body,
      footer,
    };
  }
  const verdict =
    cells.actual.length === n
      ? `Requests left out of order: ${count(moved.size)} of ${count(n)}`
      : `${plural(cells.actual.length, "request")} logged, ${count(n)} expected`;
  return { verdict, ...qualifier, body, footer };
}

function reportMessage(
  report: RequestOrderReport,
  hint: string,
  numeric: boolean,
): string {
  const paint = messagePaint();
  return failureMessage(hint, requestFailure(report, numeric, paint), paint);
}

// A matcher handed something it can't read fails with one verdict and
// the call that works, never a stack of what it tried. `.not` turns a
// pass into a failure, so it reports one there.
function usageFailure(
  state: ExpectMatcherState,
  name: "toRequestInOrder" | "toRenderLatestResponse",
  hint: string,
  received: unknown,
  expected: unknown,
  failure: Failure,
): MatcherReturnType {
  return {
    pass: state.isNot,
    name,
    actual: received,
    expected,
    message: () => failureMessage(hint, failure),
  };
}

const REQUEST_USAGE = "expect(log).toRequestInOrder([1, 2, 3])";

function toRequestInOrder(
  this: ExpectMatcherState,
  received: unknown,
  expected: readonly string[] | readonly number[],
  options?: RequestOrderOptions,
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(
    "toRequestInOrder",
    "received",
    "expected",
    { isNot: this.isNot },
  );
  if (!Array.isArray(expected)) {
    return usageFailure(this, "toRequestInOrder", hint, received, expected, {
      verdict: "Expected order isn't paths or seqs",
      footer: REQUEST_USAGE,
    });
  }
  // A log keeps its dropped count; URLs read from it would lose it.
  const actualUrls = isRequestOrderLog(received)
    ? received
    : urlsFromReceived(received);
  if (actualUrls === undefined) {
    return usageFailure(this, "toRequestInOrder", hint, received, expected, {
      verdict: "Received isn't a request log, its entries, or URLs",
      footer: REQUEST_USAGE,
    });
  }
  let report: RequestOrderReport;
  try {
    report = compareRequestOrder(actualUrls, expected, options ?? {});
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return usageFailure(this, "toRequestInOrder", hint, received, expected, {
      verdict: "Couldn't compare the request order",
      body: [`  ${reason.replace(/^plautus: /, "")}`],
    });
  }
  const numeric = isNumberArray(expected);
  return {
    pass: report.pass,
    name: "toRequestInOrder",
    expected: report.expected,
    actual: report.actual,
    message: () => reportMessage(report, hint, numeric),
  };
}

// Loaded on first use, since the order entry's other matchers read
// logs and need none of the page waits `send-once.ts` brings.
async function sendOnce(
  this: ExpectMatcherState,
  received: unknown,
  urlGlob: string,
  action: () => unknown,
  options?: SendOnceOptions,
): Promise<MatcherReturnType> {
  const { sendOnce: hold } = await import("./send-once.ts");
  return hold.call(this, received, urlGlob, action, options);
}

/**
 * `toRequestInOrder`, `toRenderLatestResponse` and `toSendOnce`, for
 * `expect.extend(orderMatchers)`: a log, entries or URLs against an
 * expected order, a page or its rendered sequence against the
 * responses in arrival order, each failing with the sequences it read,
 * and an action against the requests it sent.
 */
export const orderMatchers: {
  /**
   * Holds the order requests went out in: a log, its entries or URLs
   * against the seq numbers or URLs expected, failing with
   * both sequences.
   *
   * ```ts
   * expect(log).toRequestInOrder([1, 2, 3]);
   * ```
   */
  readonly toRequestInOrder: typeof toRequestInOrder;
  /**
   * Holds what a page rendered to the newest response that reached it:
   * waits for matching bodies still in flight and two frames, then
   * reads `[data-plautus-seq]` (or `read`), so a late, older response
   * that overwrote a newer one fails.
   *
   * ```ts
   * const responses = startResponseOrder(page, { filter: "/intent" });
   * await expect(page).toRenderLatestResponse(responses);
   * ```
   */
  readonly toRenderLatestResponse: typeof toRenderLatestResponse;
  /**
   * Holds an action to one request: hears the page's requests from before
   * `action` until it resolves and the page goes quiet (two frames with no
   * timeout or request pending, so a debounced or retried duplicate counts),
   * then passes when exactly one URL matched `urlGlob`. Fails with the count
   * and each method and URL, or says no request matched. `method` counts one
   * method only. Takes no `.not`.
   *
   * ```ts
   * const save = () => page.dblclick("#save");
   * await expect(page).toSendOnce("/api/save", save);
   * ```
   */
  readonly toSendOnce: typeof sendOnce;
} = { toRequestInOrder, toRenderLatestResponse, toSendOnce: sendOnce };
