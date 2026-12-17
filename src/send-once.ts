// Send once: how many requests one action sent to a URL. The page's
// request events are heard from before the action until it
// resolves and the page goes quiet: two frames with no timeout pending
// (a debounce, a retry) and no request it started in flight, read again
// until nothing new starts, so a duplicate sent late still counts.

import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import {
  count,
  type Failure,
  failureMessage,
  messagePaint,
  type Paint,
} from "./message.ts";
import {
  type SettlePage,
  trackTimersInDocument,
  urlPattern,
} from "./settle.ts";
import { didYouMean } from "./suggest.ts";
import { aligned } from "./terminal.ts";

/** Options for `toSendOnce`. */
export interface SendOnceOptions {
  /**
   * Count only requests with this HTTP method, as `POST`, so a save
   * followed by a reload of the same URL counts the save alone.
   * Default any method.
   */
  readonly method?: string;
  /**
   * The longest wait in ms after the action for the page to go quiet.
   * Default the `expect`'s timeout.
   */
  readonly timeoutMs?: number;
}

// `afterMs` counts from the first request the action sent, so a
// late duplicate shows how late.
interface SentRequest {
  readonly method: string;
  readonly url: string;
  readonly afterMs: number;
}

interface RequestEvent {
  url(): string;
  method(): string;
  redirectedFrom?(): unknown;
}

type RequestListener = (request: RequestEvent) => unknown;

type RequestEventName = "request" | "requestfinished" | "requestfailed";

interface SendOncePage extends SettlePage {
  on(event: RequestEventName, listener: RequestListener): unknown;
  off(event: RequestEventName, listener: RequestListener): unknown;
}

const NAME = "toSendOnce";
const OPTION_KEYS = ["method", "timeoutMs"];
const USAGE =
  'expect(page).toSendOnce("/api/save", () => page.dblclick("#save"))';
// The rows a zero-match failure lists of what the action sent instead,
// since a wrong glob most often shows as a near miss.
const SHOWN = 5;

const FIX =
  "disable the control while its request is in flight, or drop a repeat";
const WHY = "a second click or a late retry saves, posts or charges twice";
const PRINCIPLE = "Error prevention (non-idempotent requests, RFC 9110 §9.2.2)";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// A locator has `evaluate` but no request events, so this tells a page
// from one.
function isSendOncePage(value: unknown): value is SendOncePage {
  return (
    isRecord(value) &&
    typeof value["on"] === "function" &&
    typeof value["off"] === "function" &&
    typeof value["evaluate"] === "function"
  );
}

const shown = (value: unknown): string =>
  typeof value === "function"
    ? "a function"
    : value === undefined
      ? "undefined"
      : JSON.stringify(value);

// The first usage problem, as a verdict and its fix, checked before the
// action runs or any listener goes on, so a bad call never acts.
function usageOf(
  received: unknown,
  urlGlob: unknown,
  action: unknown,
  options: unknown,
): Failure | undefined {
  if (!isSendOncePage(received))
    return {
      verdict: `${NAME} hears a page's requests, not ${isRecord(received) ? "a locator or another object" : shown(received)}`,
      footer: `pass the page, and act on the locator in the action: ${USAGE}`,
    };
  if (typeof urlGlob !== "string" || urlGlob === "")
    return {
      verdict: `${NAME} takes a URL glob, as /api/save or /api/*, not ${shown(urlGlob)}`,
      footer: USAGE,
    };
  if (typeof action !== "function")
    return {
      verdict: `${NAME} takes the action as a function, not ${shown(action)}`,
      footer: USAGE,
    };
  if (options === undefined) return undefined;
  if (!isRecord(options) || Array.isArray(options))
    return {
      verdict: `${NAME} takes its options as an object, not ${shown(options)}`,
      footer: `it takes ${OPTION_KEYS.join(", ")}`,
    };
  for (const key of Object.keys(options)) {
    if (OPTION_KEYS.includes(key)) continue;
    return {
      verdict: `${NAME} doesn't take ${key}${didYouMean(key, OPTION_KEYS)}`,
      footer: `it takes ${OPTION_KEYS.join(", ")}`,
    };
  }
  const { method, timeoutMs } = options;
  if (
    method !== undefined &&
    (typeof method !== "string" || !/^[A-Za-z]+$/.test(method))
  )
    return {
      verdict: `${NAME}: method is an HTTP method, as POST, not ${shown(method)}`,
    };
  if (
    timeoutMs !== undefined &&
    !(
      typeof timeoutMs === "number" &&
      Number.isFinite(timeoutMs) &&
      timeoutMs > 0
    )
  )
    return {
      verdict: `${NAME}: timeoutMs is how long in ms to wait after the action, above 0, not ${shown(timeoutMs)}`,
    };
  return undefined;
}

// Page side, self-contained as every function statius evaluates must
// be: waits a frame at a time, on the real frame and timer freeze kept,
// until two frames pass with no timeout the timer tracker saw pending
// and no request `watch`'s tracker saw in flight, or
// `timeoutMs` passed.
async function quietInPage(timeoutMs: number): Promise<void> {
  const kept: unknown = Reflect.get(window, "__plautusTimers");
  const keep = (name: string): unknown =>
    typeof kept === "object" && kept !== null
      ? Reflect.get(kept, name)
      : undefined;
  const keptFrame = keep("requestAnimationFrame");
  const keptTimeout = keep("setTimeout");
  const frame = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (typeof keptFrame === "function")
        Reflect.apply(keptFrame, undefined, [() => resolve()]);
      else requestAnimationFrame(() => resolve());
    });
  let expired = false;
  // Marked, since the timer tracker would otherwise count this cap as a
  // delay the page has pending.
  const expire = (): void => {
    expired = true;
  };
  Reflect.set(expire, Symbol.for("plautus.settle"), true);
  if (typeof keptTimeout === "function")
    Reflect.apply(keptTimeout, undefined, [expire, timeoutMs]);
  else setTimeout(expire, timeoutMs);
  const pending = (): boolean => {
    const timers: unknown = Reflect.get(window, "__plautusPending");
    const timeouts: unknown =
      typeof timers === "object" && timers !== null
        ? Reflect.get(timers, "pending")
        : undefined;
    if (timeouts instanceof Map && timeouts.size > 0) return true;
    const requests: unknown = Reflect.get(
      window,
      Symbol.for("plautus.requests"),
    );
    return (
      typeof requests === "object" &&
      requests !== null &&
      Number(Reflect.get(requests, "pending")) > 0
    );
  };
  let still = 0;
  while (!expired && still < 2) {
    await frame();
    still = pending() ? 0 : still + 1;
  }
}

interface Heard {
  readonly sent: readonly SentRequest[];
  readonly matched: readonly SentRequest[];
  inFlight(): number;
  idle(timeoutMs: number): Promise<void>;
  stop(): void;
}

// The page's request events from now until `stop`: every request the
// action started, for the in-flight count and the rows a zero-match
// failure shows, and the matching ones apart.
function listen(
  page: SendOncePage,
  matches: (request: RequestEvent) => boolean,
): Heard {
  const sent: SentRequest[] = [];
  const matched: SentRequest[] = [];
  const inFlight = new Set<object>();
  let first: number | undefined;
  let waiters: (() => void)[] = [];
  const onRequest: RequestListener = (request) => {
    inFlight.add(request);
    // A redirect's next hop is the same send, so only its first counts.
    const from: unknown = request.redirectedFrom?.();
    if (from !== null && from !== undefined) return;
    const at = performance.now();
    first ??= at;
    const entry = {
      method: request.method().toUpperCase(),
      url: request.url(),
      afterMs: Math.round(at - first),
    };
    sent.push(entry);
    if (matches(request)) matched.push(entry);
  };
  const onDone: RequestListener = (request) => {
    if (!inFlight.delete(request) || inFlight.size > 0) return;
    const ready = waiters;
    waiters = [];
    for (const wake of ready) wake();
  };
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  return {
    sent,
    matched,
    inFlight: (): number => inFlight.size,
    idle(timeoutMs: number): Promise<void> {
      if (inFlight.size === 0) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, timeoutMs);
      waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
      return promise;
    },
    stop(): void {
      page.off("request", onRequest);
      page.off("requestfinished", onDone);
      page.off("requestfailed", onDone);
    },
  };
}

// After the action, rounds of page quiet then requests done, until a
// round starts nothing new: a response's handler, or a timeout that
// fires after the last frame, can send again. A navigation drops the
// page side; the requests still finish on the node side.
async function waitQuiet(
  page: SendOncePage,
  heard: Heard,
  timeoutMs: number,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  const left = (): number => Math.max(0, deadline - performance.now());
  let pageSide = true;
  while (left() > 0) {
    const before = heard.sent.length;
    if (pageSide)
      await page.evaluate(quietInPage, left()).catch(() => {
        pageSide = false;
      });
    if (heard.inFlight() > 0) {
      await heard.idle(left());
      continue;
    }
    if (heard.sent.length === before) return;
  }
}

// A path glob matches on any origin, so the rows show the path; a full
// URL glob shows the full URL.
function urlShown(url: string, urlGlob: string): string {
  if (!urlGlob.startsWith("/")) return url;
  try {
    const parsed = new URL(url);
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

function rows(
  requests: readonly SentRequest[],
  urlGlob: string,
  paint: Paint,
): string[] {
  return aligned(
    requests.map((request, index) => [
      request.method,
      urlShown(request.url, urlGlob),
      index === 0 ? "" : paint.dim(`+${count(request.afterMs)} ms`),
    ]),
  );
}

function sendFailure(
  heard: Heard,
  urlGlob: string,
  method: string | undefined,
  paint: Paint,
): Failure {
  const { matched } = heard;
  const target = method === undefined ? urlGlob : `${method} ${urlGlob}`;
  if (matched.length === 0) {
    const others = heard.sent;
    if (others.length === 0)
      return {
        verdict: `Sent no ${method === undefined ? "" : `${method} `}request matching ${urlGlob}`,
        qualifier: "the action sent no request",
        footer:
          "check that the action reaches the control, and that it isn't disabled",
      };
    const body = rows(others.slice(0, SHOWN), urlGlob, paint);
    if (others.length > SHOWN)
      body.push(paint.dim(`  … ${count(others.length - SHOWN)} more`));
    return {
      verdict: `Sent no ${method === undefined ? "" : `${method} `}request matching ${urlGlob}`,
      qualifier: `the action sent ${count(others.length)} other${others.length === 1 ? "" : "s"}`,
      body,
      footer: `check the glob against these: /api/* takes one path segment, /api/** any`,
    };
  }
  const body = rows(matched, urlGlob, paint);
  if (matched.length === 1)
    return { mark: "pass", verdict: `Sent ${target} once`, body };
  return {
    verdict: `Sent ${target} ${count(matched.length)} times, expected once`,
    body,
    footer: [FIX, WHY, PRINCIPLE],
  };
}

// Named apart from `toSendOnce`, since a `to` function is pure and
// this one acts on the page; `orderMatchers` loads it on first use.
export async function sendOnce(
  this: ExpectMatcherState,
  received: unknown,
  urlGlob: string,
  action: () => unknown,
  options?: SendOnceOptions,
): Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(NAME, "page", "urlGlob, action", {
    isNot: this.isNot,
  });
  // `.not` would pass a lost save and a doubled one alike, so it fails
  // before any work, with `pass: true` for the negation to fail on.
  if (this.isNot)
    return {
      pass: true,
      name: NAME,
      message: () =>
        failureMessage(hint, {
          verdict: `${NAME} doesn't take .not`,
          footer:
            "it holds one send; for another count, read startRequestOrder(page).log",
        }),
    };
  const usage = usageOf(received, urlGlob, action, options);
  if (usage !== undefined || !isSendOncePage(received))
    return {
      pass: false,
      name: NAME,
      actual: received,
      message: () =>
        failureMessage(hint, usage ?? { verdict: `${NAME}: not a page` }),
    };
  const method = options?.method?.toUpperCase();
  const pattern = urlPattern(urlGlob);
  const heard = listen(
    received,
    (request) =>
      pattern.test(request.url()) &&
      (method === undefined || request.method().toUpperCase() === method),
  );
  try {
    await trackTimersInDocument(received);
    await action();
    await waitQuiet(received, heard, options?.timeoutMs ?? this.timeout);
  } finally {
    heard.stop();
  }
  return {
    pass: heard.matched.length === 1,
    name: NAME,
    expected: 1,
    actual: heard.matched,
    message: () => {
      const paint = messagePaint();
      return failureMessage(
        hint,
        sendFailure(heard, urlGlob, method, paint),
        paint,
      );
    },
  };
}
