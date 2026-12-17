// Watch: records what a page reports going wrong while a test runs, from
// statius's page events, so a test can hold the run clean. A console
// error, an exception or rejection nothing caught, a request that got no
// answer, and a document or subresource answered 400 or above are each a
// fault the page's user may never see but will hit. Listeners attach at
// once, so a watch made before the first `goto` sees the page load. It
// also installs the timer and request trackers `settle`'s `timers`, the
// `feedback` rule and `announcements` read, so one call before the first
// `goto` arms everything plautus records over time.

import { PlautusError } from "./errors.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import {
  count,
  type Failure,
  failureMessage,
  messagePaint,
  nameRows,
  type Paint,
} from "./message.ts";
import { type SettlePage, trackPageTimers, trackRequests } from "./settle.ts";
import { didYouMean } from "./suggest.ts";
import { SEPARATOR, truncatePath, truncateWords } from "./terminal.ts";

/** Options for `watch`. */
export interface WatchOptions {
  /**
   * What the run may report: a string is found in an event's text or
   * URL, a RegExp tested against each. A match is left out of `events`.
   */
  readonly ignore?: readonly (string | RegExp)[];
  /**
   * Also record `console.warn`, which is often a library's deprecation
   * notice. Default false.
   */
  readonly warnings?: boolean;
  /**
   * Record the page's document or a subresource answered with a status
   * of 400 or above. Default true.
   */
  readonly status?: boolean;
}

/** One thing a page reported going wrong while a watch ran. */
export interface WatchEvent {
  /**
   * `error` and `warning`, a console message; `uncaught`, an exception
   * or a promise rejection nothing caught; `failed`, a request that got
   * no response; `status`, the page's document or a subresource
   * answered 400 or above.
   */
  readonly kind: "error" | "warning" | "uncaught" | "failed" | "status";
  /**
   * The message, the exception, the network error, or the status, as
   * `404 Not Found`. A console message or exception keeps every line.
   */
  readonly text: string;
  /**
   * The request's URL, or the script an exception came from; null when the
   * browser doesn't say.
   */
  readonly url: string | null;
  /**
   * The line in `url` an exception came from; null when the browser
   * doesn't say.
   */
  readonly line: number | null;
  /** When it happened, in ms since `watch` started. */
  readonly at: number;
}

/** What `watch` returns, and what `toBeClean` reads. */
export interface Watch {
  /**
   * What the page reported so far, in order, leaving out what
   * `ignore` matched. A document answered 400 or above joins once the
   * page shows it, in the place it arrived.
   */
  readonly events: readonly WatchEvent[];
  /**
   * Stops recording; what was recorded stays. The timer and request
   * trackers stay in the page, since `settle` and `feedback` still
   * read them.
   */
  stop(): void;
}

// The slice of a request `watch` reads, kept out of the exports since
// only WatchPage names it.
interface WatchRequest {
  url(): string;
  isNavigationRequest(): boolean;
  failure(): { errorText: string } | null;
}

type ConsoleListener = (message: { type(): string; text(): string }) => unknown;
type ErrorListener = (error: Error) => unknown;
type FailedListener = (request: WatchRequest) => unknown;
type ResponseListener = (response: {
  url(): string;
  status(): number;
  statusText(): string;
  request(): WatchRequest;
}) => unknown;

/**
 * The slice of a page `watch` needs: its `console`, `pageerror`,
 * `requestfailed` and `response` events, `off` to stop, `url` to
 * tell its document from a frame's, and `addInitScript` and
 * `evaluate` for the trackers.
 */
export interface WatchPage extends SettlePage {
  url(): string;
  addInitScript(script: string): Promise<void>;
  on(event: "console", listener: ConsoleListener): unknown;
  on(event: "pageerror", listener: ErrorListener): unknown;
  on(event: "requestfailed", listener: FailedListener): unknown;
  on(event: "response", listener: ResponseListener): unknown;
  off(event: "console", listener: ConsoleListener): unknown;
  off(event: "pageerror", listener: ErrorListener): unknown;
  off(event: "requestfailed", listener: FailedListener): unknown;
  off(event: "response", listener: ResponseListener): unknown;
}

const OPTION_KEYS = ["ignore", "warnings", "status"];

// What toBeClean reads beside the events: how many `ignore` left out,
// and the origins of the documents the page opened, so a URL on one
// prints as its path. Kept under a symbol so the handle's surface is
// only `events` and `stop`.
const STATE = Symbol.for("plautus.watch");

interface WatchState {
  allowed: number;
  readonly origins: string[];
}

// WebKit logs each failed load as a console error too; the `status` or
// `failed` event already names it, with its URL, and `status: false`
// must turn it off.
const LOAD_FAILED = /^Failed to load resource: /;

// An abort is left out because it is the page's own choice: a
// navigation away, or an AbortController dropping a stale request.
// Chromium says net::ERR_ABORTED, WebKit that the load was cancelled.
const ABORTED = /ERR_ABORTED|cancel/i;

// Read from the first frame of a V8 stack, since Chromium's error
// carries no other location: `at f (http://host/app.js:3:22)` or
// `at http://host/app.js:4:1`.
const FRAME = /^\s*at (?:.*?\()?(\S+?):(\d+):\d+\)?$/m;

function checkOptions(options: WatchOptions): void {
  for (const key of Object.keys(options)) {
    if (OPTION_KEYS.includes(key)) continue;
    throw new PlautusError(
      "PL_USAGE",
      `plautus: watch doesn't take ${key}; it takes ${OPTION_KEYS.join(", ")}${didYouMean(key, OPTION_KEYS)}`,
    );
  }
  for (const pattern of options.ignore ?? []) {
    if (pattern instanceof RegExp || (typeof pattern === "string" && pattern))
      continue;
    throw new PlautusError(
      "PL_USAGE",
      `plautus: watch: ignore takes strings found in an event's text or URL, or RegExps, not ${JSON.stringify(pattern)}`,
    );
  }
}

export const firstLine = (text: string): string => text.split("\n", 1)[0] ?? "";

// Each engine reports the type its own way, so the text reads alike:
// Chromium's error is the whole V8 description, its type in the
// message; WebKit's carries the type as the error's name, and names a
// rejection `Unhandled Promise Rejection`.
function uncaughtText(error: Error): string {
  const message = error.message;
  const head = firstLine(message);
  if (error.name === "" || head.startsWith(`${error.name}:`)) return message;
  if (error.name === "Error" && /^(\S+: |Uncaught\b)/.test(head))
    return message;
  return `${error.name}: ${message}`;
}

// The bare code when the server sends no reason, since `404 ` with a
// trailing space would read as a cut message.
const statusLine = (status: number, text: string): string =>
  text === "" ? String(status) : `${status} ${text}`;

const withoutHash = (url: string): string => url.split("#", 1)[0] ?? url;

// A navigation answered 400 or above, held until the page's URL says
// whether it is the page's document: statius's request doesn't name
// its frame, and Chromium marks a frame's navigation as one too. The
// document is the navigation answered at the URL the page shows, so a
// redirect counts by where it ended. `index` is where in `events`
// it arrived.
interface HeldDocument {
  readonly text: string;
  readonly url: string;
  readonly at: number;
  index: number;
}

function matchesIgnore(
  ignore: readonly (string | RegExp)[],
  text: string,
  url: string | null,
): boolean {
  return ignore.some((pattern) =>
    [text, url ?? ""].some((value) =>
      typeof pattern === "string"
        ? value.includes(pattern)
        : new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")).test(
            value,
          ),
    ),
  );
}

/**
 * Records what the page reports going wrong, from the call until
 * `stop()`:
 * console errors (and warnings, with `warnings: true`), exceptions and
 * promise rejections nothing caught, requests that got no response,
 * and the page's document or a subresource answered 400 or above.
 * Hold the run with `toBeClean`; an event `ignore` matches is left
 * out. It also tracks the page's timeouts and fetch and
 * XMLHttpRequest calls, in this document and every one after it, for
 * `settle(page, { timers: true })`,
 * the `feedback` rule and `announcements`. Await it before the first
 * `goto`, and before `freeze`, so request times come from the
 * real clock.
 *
 * ```ts
 * const run = await watch(page, { ignore: [/favicon/] });
 * await page.goto("/");
 * await expect(run).toBeClean();
 * ```
 */
export async function watch(
  page: WatchPage,
  options: WatchOptions = {},
): Promise<Watch> {
  checkOptions(options);
  const ignore = options.ignore ?? [];
  const warnings = options.warnings ?? false;
  const statuses = options.status ?? true;
  const start = performance.now();
  const events: WatchEvent[] = [];
  const state: WatchState = { allowed: 0, origins: [] };
  const held: HeldDocument[] = [];
  const elapsed = (): number => Math.round(performance.now() - start);
  const record = (
    kind: WatchEvent["kind"],
    text: string,
    url: string | null = null,
    line: number | null = null,
  ): void => {
    if (matchesIgnore(ignore, text, url)) {
      state.allowed += 1;
      return;
    }
    events.push({ kind, text, url, line, at: elapsed() });
  };
  // Files each held document the page shows, where it arrived. A read
  // keeps the rest, since a navigation may not have committed yet, and
  // moves them to the end, so nothing joins before what a reader saw;
  // the next navigation or `stop` drops them, as a frame's.
  const fileDocuments = (final: boolean): void => {
    const shown = withoutHash(page.url());
    const waiting: HeldDocument[] = [];
    let added = 0;
    for (const entry of held.splice(0)) {
      if (withoutHash(entry.url) !== shown) {
        if (!final) waiting.push(entry);
        continue;
      }
      if (matchesIgnore(ignore, entry.text, entry.url)) {
        state.allowed += 1;
        continue;
      }
      const { text, url, at } = entry;
      events.splice(entry.index + added, 0, {
        kind: "status",
        text,
        url,
        line: null,
        at,
      });
      added += 1;
    }
    for (const entry of waiting) entry.index = events.length;
    held.push(...waiting);
  };
  const onConsole: ConsoleListener = (message) => {
    const type = message.type();
    const text = message.text();
    if (type === "error" && !LOAD_FAILED.test(text)) record("error", text);
    else if (type === "warning" && warnings) record("warning", text);
  };
  const onError: ErrorListener = (error) => {
    const frame = FRAME.exec(error.message);
    record(
      "uncaught",
      uncaughtText(error),
      frame?.[1] ?? null,
      frame?.[2] === undefined ? null : Number(frame[2]),
    );
  };
  const onFailed: FailedListener = (request) => {
    const text = request.failure()?.errorText ?? "failed";
    if (!ABORTED.test(text)) record("failed", text, request.url());
  };
  const onResponse: ResponseListener = (response) => {
    const url = response.url();
    const status = response.status();
    const failed = statuses && status >= 400;
    if (response.request().isNavigationRequest()) {
      // The page still shows the document before this one.
      fileDocuments(true);
      const origin = URL.canParse(url) ? new URL(url).origin : null;
      if (origin !== null && !state.origins.includes(origin))
        state.origins.push(origin);
      if (failed)
        held.push({
          text: statusLine(status, response.statusText()),
          url,
          at: elapsed(),
          index: events.length,
        });
      return;
    }
    if (failed)
      record("status", statusLine(status, response.statusText()), url);
  };
  page.on("console", onConsole);
  page.on("pageerror", onError);
  page.on("requestfailed", onFailed);
  page.on("response", onResponse);
  let stopped = false;
  const handle: Watch = {
    get events(): readonly WatchEvent[] {
      if (!stopped) fileDocuments(false);
      return events;
    },
    stop(): void {
      if (stopped) return;
      fileDocuments(true);
      stopped = true;
      page.off("console", onConsole);
      page.off("pageerror", onError);
      page.off("requestfailed", onFailed);
      page.off("response", onResponse);
    },
  };
  Object.defineProperty(handle, STATE, { value: state });
  // The listeners are on before this first await, so nothing the page
  // reports while the trackers install is missed.
  try {
    await trackPageTimers(page);
    await trackRequests(page);
  } catch (error) {
    handle.stop();
    throw error;
  }
  return handle;
}

// The principle a failure ends with, shared by `toBeClean`, `check
// --clean` and `why clean`, so the three can't word it apart.
export const CLEAN_PRINCIPLE: {
  readonly name: string;
  readonly principle: string;
  readonly source: string;
  readonly why: string;
} = {
  name: "Robustness",
  principle: "a clean run; no WCAG criterion covers it",
  source:
    "https://github.com/metonym/plautus/blob/master/docs/watch.md#why-a-clean-run",
  why: "a page that logs errors has a fault its user may never see, but will hit",
};

function stateOf(value: unknown): WatchState | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const state: unknown = Reflect.get(value, STATE);
  if (typeof state !== "object" || state === null) return undefined;
  const allowed: unknown = Reflect.get(state, "allowed");
  const origins: unknown = Reflect.get(state, "origins");
  if (typeof allowed !== "number" || !Array.isArray(origins)) return undefined;
  const strings = origins.filter(
    (origin): origin is string => typeof origin === "string",
  );
  return { allowed, origins: strings };
}

function isWatch(value: unknown): value is Watch {
  return (
    typeof value === "object" &&
    value !== null &&
    stateOf(value) !== undefined &&
    Array.isArray(Reflect.get(value, "events"))
  );
}

// Exported because `check` prints a URL on a document the page opened
// as its path, as `toBeClean` does.
export const watchOrigins = (run: Watch): readonly string[] =>
  stateOf(run)?.origins ?? [];

export const EVENT_LABEL: Readonly<Record<WatchEvent["kind"], string>> = {
  error: "console.error",
  warning: "console.warn",
  uncaught: "uncaught",
  failed: "failed",
  status: "status",
};

// A URL on a document the page opened prints as its path, since the
// test wrote it so in `goto`; another origin's stays whole.
export function shortUrl(url: string, origins: readonly string[]): string {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  return origins.includes(parsed.origin)
    ? `${parsed.pathname}${parsed.search}`
    : url;
}

// Capped because twenty lines show what kind of trouble a page is in;
// the rest are in `events`.
const SHOWN = 20;

// Cut so a message line holds to the 80 columns a terminal opens at:
// the text and where it came from share what the label leaves.
const TEXT_WIDTH = 56;
const WHERE_WIDTH = 40;

function eventRows(
  paint: Paint,
  events: readonly WatchEvent[],
  origins: readonly string[],
): (readonly [string, string])[] {
  return events.map((event) => {
    const url = event.url === null ? null : shortUrl(event.url, origins);
    const where =
      url === null
        ? ""
        : `${SEPARATOR}${truncatePath(url, WHERE_WIDTH)}${event.line === null ? "" : `:${event.line}`}`;
    const text = truncateWords(firstLine(event.text), TEXT_WIDTH);
    return [EVENT_LABEL[event.kind], `${text}${paint.dim(where)}`];
  });
}

// The first problem as an ignore entry, so the footer shows the call
// that would let it through: its URL's path, else its text's
// first words.
function ignoreExample(event: WatchEvent, origins: readonly string[]): string {
  const source =
    event.url === null
      ? truncateWords(firstLine(event.text), 32).replace(/…$/, "")
      : (shortUrl(event.url, origins).split("?", 1)[0] ?? event.url);
  return JSON.stringify(source);
}

function cleanFailure(run: Watch, state: WatchState, paint: Paint): Failure {
  const problems = run.events;
  const qualifier =
    state.allowed === 0 ? {} : { qualifier: `${count(state.allowed)} allowed` };
  const [first] = problems;
  if (first === undefined)
    return { verdict: "No problems while the test ran", ...qualifier };
  const noun = problems.length === 1 ? "problem" : "problems";
  const rows = nameRows(
    paint,
    eventRows(paint, problems.slice(0, SHOWN), state.origins),
  );
  if (problems.length > SHOWN)
    rows.push(`  … ${count(problems.length - SHOWN)} more, in events`);
  return {
    verdict: `${count(problems.length)} ${noun} while the test ran`,
    ...qualifier,
    body: rows,
    footer: [
      `to ignore one, name its text or URL: watch(page, { ignore: [${ignoreExample(first, state.origins)}] })`,
      CLEAN_PRINCIPLE.why,
      `${CLEAN_PRINCIPLE.name} (${CLEAN_PRINCIPLE.principle})`,
    ],
  };
}

// Synchronous, since the events are already recorded: an error a timer
// throws later isn't seen until the test waits for what that
// timer does.
function toBeClean(
  this: ExpectMatcherState,
  received: unknown,
): MatcherReturnType {
  const name = "toBeClean";
  const hint = this.utils.matcherHint(name, "watch", "", {
    isNot: this.isNot,
  });
  const state = stateOf(received);
  if (!isWatch(received) || state === undefined) {
    return {
      pass: false,
      name,
      actual: received,
      message: () =>
        failureMessage(hint, {
          verdict: `${name} reads what watch(page) recorded`,
          footer:
            "const run = await watch(page) before the first goto, then expect(run).toBeClean()",
        }),
    };
  }
  const pass = received.events.length === 0;
  return {
    pass,
    name,
    actual: received.events,
    message: () => {
      const paint = messagePaint();
      const failure = cleanFailure(received, state, paint);
      return failureMessage(
        hint,
        pass ? { ...failure, mark: "pass" } : failure,
        paint,
      );
    },
  };
}

// index.ts spreads these into `matchers`, so a test extends with
// one object.
export const watchMatchers: {
  /**
   * Holds a `watch(page)` handle to a clean run: it fails when the page
   * logged a console error, threw or rejected with nothing to catch it,
   * lost a request, or got a 400 or above for its document or a
   * subresource, one line each with its kind, text and where it came
   * from. It reads what was recorded when it runs, after what `ignore`
   * left out.
   *
   * ```ts
   * const run = await watch(page, { ignore: [/favicon/] });
   * await page.goto("/");
   * await expect(run).toBeClean();
   * ```
   */
  readonly toBeClean: typeof toBeClean;
} = { toBeClean };
