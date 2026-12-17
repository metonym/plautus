// Settle: one evaluate that waits fonts, images in view, finite
// animations, and a frame, so a screenshot never races a late layout or a
// late image. Infinite animations are skipped, never waited on, and the
// wait caps at timeoutMs. Under a frozen clock it waits on the real
// timers `freeze` kept, since the clock's own never fire unless run.
// With `timers`, it also waits out the timeouts `watch`'s tracker saw,
// so a hover or close delay that was going to fire has fired.

// A font or animation that never ends can't hold the settle
// past this.
export const SETTLE_TIMEOUT_MS = 1000;

/** Options for `settle`. */
export interface SettleOptions {
  /** Per wait cap for fonts, images, animations, and timers. Default 1,000. */
  readonly timeoutMs?: number;
  /**
   * Also wait until no timeout of up to 1,000 ms the page set since
   * `watch(page)` is pending, and the animations they start have ended.
   * Throws without `watch`. Default false.
   */
  readonly timers?: boolean;
  /**
   * First finish every finite CSS and Web animation and pause every
   * infinite one at time 0, so a shot meets one fixed frame.
   * Default false.
   */
  readonly finish?: boolean;
}

/** The slice of a page `settle` and `readLens` need: one evaluate. */
export interface SettlePage {
  evaluate<R, A = undefined>(
    fn: ((arg: A) => R) | string,
    arg?: A,
  ): Promise<Awaited<R>>;
}

/** The slice of a page `trackTimers` needs. */
export interface TrackTimersPage extends SettlePage {
  addInitScript(script: string): Promise<void>;
}

/** Options for `trackTimers`. */
export interface TrackTimersOptions {
  /**
   * The longest timeout tracked, in milliseconds; a longer one is a
   * cache or a poll, not a delay to wait out. Default 1,000, the
   * settle cap.
   */
  readonly maxDelayMs?: number;
}

/** The slice of a locator `settle` needs: one evaluate. */
export interface SettleLocator {
  evaluate<R, A>(
    fn: (element: Element, arg: A) => R,
    arg: A,
  ): Promise<Awaited<R>>;
}

// Page side. An infinite animation has no end to jump to, so it stops
// at its start instead: either way the shot meets one fixed frame.
function finishInPage(): number {
  const animations = document.getAnimations();
  for (const animation of animations) {
    const end = animation.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) {
      try {
        animation.finish();
        continue;
      } catch {
        // A zero playback rate can't finish; it stops below.
      }
    }
    // Pause first: a pending pause sets its hold time when it lands,
    // which would undo a time set before it.
    animation.pause();
    animation.currentTime = 0;
  }
  return animations.length;
}

// Page side, self-contained since it runs as an init script. It wraps
// setTimeout only when it is the browser's own: a fake clock's timers
// fire only when the test runs the clock, so waiting on them would
// spend the whole cap. settlePage's own waits carry a mark, so they
// never count.
function trackTimersInPage(maxDelayMs: number): void {
  if (Reflect.get(globalThis, "__plautusPending") !== undefined) return;
  const set: unknown = Reflect.get(globalThis, "setTimeout");
  const clear: unknown = Reflect.get(globalThis, "clearTimeout");
  const pending = new Map<unknown, number>();
  const native =
    typeof set === "function" &&
    typeof clear === "function" &&
    Function.prototype.toString.call(set).includes("[native code]");
  Reflect.set(globalThis, "__plautusPending", { pending, active: native });
  if (!native) return;
  const mark = Symbol.for("plautus.settle");
  Reflect.set(
    globalThis,
    "setTimeout",
    (handler: unknown, delay?: unknown, ...args: unknown[]): unknown => {
      const ms = Number(delay) || 0;
      if (
        typeof handler !== "function" ||
        Reflect.get(handler, mark) === true ||
        !(ms > 0 && ms <= maxDelayMs)
      ) {
        const untracked: unknown = Reflect.apply(set, globalThis, [
          handler,
          delay,
          ...args,
        ]);
        return untracked;
      }
      const id: unknown = Reflect.apply(set, globalThis, [
        (...params: unknown[]): void => {
          pending.delete(id);
          Reflect.apply(handler, globalThis, params);
        },
        delay,
        ...args,
      ]);
      pending.set(id, ms);
      return id;
    },
  );
  Reflect.set(globalThis, "clearTimeout", (id?: unknown): void => {
    pending.delete(id);
    Reflect.apply(clear, globalThis, [id]);
  });
}

// In this document and every one after it, for `watch` and the
// deprecated `trackTimers`. The first install in a document wins, so a
// second one with another `maxDelayMs` changes nothing there.
export async function trackPageTimers(
  page: TrackTimersPage,
  maxDelayMs: number = SETTLE_TIMEOUT_MS,
): Promise<void> {
  const source = `(${trackTimersInPage.toString()})(${JSON.stringify(maxDelayMs)});`;
  await page.addInitScript(source);
  await page.evaluate(source);
}

/**
 * Tracks the page's pending timeouts, in this document and every one
 * after it, so `settle(page, { timers: true })` can wait them out.
 * A timeout set before it isn't seen. Timeouts of 0 ms and those over
 * `maxDelayMs` (default 1,000) aren't tracked, and neither are
 * statius's clock's: they fire only when the test runs the clock.
 *
 * @deprecated Call `watch(page)` before the first `goto`; it tracks
 * timeouts too.
 */
export async function trackTimers(
  page: TrackTimersPage,
  options: TrackTimersOptions = {},
): Promise<void> {
  await trackPageTimers(page, options.maxDelayMs ?? SETTLE_TIMEOUT_MS);
}

// This document only, with no init script, since a check that waits
// out one action's delays would otherwise leave a script behind for
// every document after it, one per call.
export async function trackTimersInDocument(
  page: SettlePage,
  maxDelayMs: number = SETTLE_TIMEOUT_MS,
): Promise<void> {
  await page.evaluate(
    `(${trackTimersInPage.toString()})(${JSON.stringify(maxDelayMs)});`,
  );
}

// Page side, self-contained since it runs as an init script. Each
// fetch and XMLHttpRequest counts from its call until its response
// arrives or it fails, with the time the page first showed it was
// busy while it ran: a shown `aria-busy="true"`, progressbar or
// `<progress>`, read when the request starts and on each mutation, or
// a shown live region whose text a mutation changed. A mutation made
// in the task that starts a request is observed after it, so either
// order counts as at once. Times come from the `performance.now` the
// page had when this ran, so a clock installed after it can't
// stop them.
function trackRequestsInPage(): void {
  const key = Symbol.for("plautus.requests");
  if (Reflect.get(globalThis, key) !== undefined) return;
  const now = performance.now.bind(performance);
  interface Entry {
    url: string;
    method: string;
    start: number;
    end: number | null;
    busy: number | null;
  }
  const entries: Entry[] = [];
  const unseen = new Set<Entry>();
  const state = { entries, mark: 0, pending: 0, now };
  Reflect.set(globalThis, key, state);
  const busy = '[aria-busy="true"], [role~="progressbar"], progress';
  const live = '[role~="status"], [aria-live]:not([aria-live="off"])';
  const shown = (el: Element): boolean =>
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== "hidden";
  const busyShown = (): boolean =>
    Array.from(document.querySelectorAll(busy)).some(shown);
  const begin = (url: string, method: string): Entry => {
    let absolute = url;
    try {
      absolute = new URL(url, location.href).href;
    } catch {
      // An unparsable URL fails the request; it still counts.
    }
    const start = now();
    const entry: Entry = {
      url: absolute,
      method: method.toUpperCase(),
      start,
      end: null,
      busy: busyShown() ? start : null,
    };
    entries.push(entry);
    state.pending++;
    if (entry.busy === null) unseen.add(entry);
    return entry;
  };
  const end = (entry: Entry): void => {
    if (entry.end !== null) return;
    entry.end = now();
    state.pending--;
    unseen.delete(entry);
  };
  new MutationObserver((records) => {
    if (unseen.size === 0) return;
    const announced = records.some((record) => {
      const at =
        record.target.nodeType === Node.ELEMENT_NODE
          ? record.target
          : record.target.parentNode;
      const region = at instanceof Element ? at.closest(live) : null;
      return (
        region !== null &&
        shown(region) &&
        (region.textContent ?? "").trim() !== ""
      );
    });
    if (!announced && !busyShown()) return;
    const at = now();
    for (const entry of unseen) entry.busy = at;
    unseen.clear();
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  const fetchBefore: unknown = Reflect.get(globalThis, "fetch");
  if (typeof fetchBefore === "function") {
    Reflect.set(globalThis, "fetch", (...args: unknown[]): unknown => {
      const [input, init] = args;
      const url =
        input instanceof Request
          ? input.url
          : input instanceof URL
            ? input.href
            : String(input);
      const given: unknown =
        typeof init === "object" && init !== null
          ? Reflect.get(init, "method")
          : undefined;
      const method =
        typeof given === "string"
          ? given
          : input instanceof Request
            ? input.method
            : "GET";
      const entry = begin(url, method);
      try {
        const result: unknown = Reflect.apply(fetchBefore, globalThis, args);
        if (result instanceof Promise)
          void result.then(
            () => end(entry),
            () => end(entry),
          );
        else end(entry);
        return result;
      } catch (error) {
        end(entry);
        throw error;
      }
    });
  }
  const proto: unknown = Reflect.get(
    Reflect.get(globalThis, "XMLHttpRequest") ?? {},
    "prototype",
  );
  const open: unknown =
    typeof proto === "object" && proto !== null
      ? Reflect.get(proto, "open")
      : undefined;
  const send: unknown =
    typeof proto === "object" && proto !== null
      ? Reflect.get(proto, "send")
      : undefined;
  if (
    typeof proto !== "object" ||
    proto === null ||
    typeof open !== "function" ||
    typeof send !== "function"
  )
    return;
  const opened = new WeakMap<object, { url: string; method: string }>();
  Reflect.set(proto, "open", function (this: object, ...args: unknown[]) {
    opened.set(this, { method: String(args[0]), url: String(args[1]) });
    const result: unknown = Reflect.apply(open, this, args);
    return result;
  });
  Reflect.set(proto, "send", function (this: EventTarget, ...args: unknown[]) {
    const target = opened.get(this);
    if (target) {
      const entry = begin(target.url, target.method);
      this.addEventListener("loadend", () => end(entry), { once: true });
    }
    const result: unknown = Reflect.apply(send, this, args);
    return result;
  });
}

// In this document and every one after it, so the `feedback` rule can
// hold what the page showed while each request was in flight. `watch`
// calls it, and so do the `slow`, `offline` and `fail=<glob>` sweep
// settings, for a page no watch armed.
export async function trackRequests(page: TrackTimersPage): Promise<void> {
  const source = `(${trackRequestsInPage.toString()})();`;
  await page.addInitScript(source);
  await page.evaluate(source);
}

// Plain data, since it crosses out of the page: times in ms from its
// document's start, `end` null while the request is in flight and
// `busy` while nothing showed the page was busy.
interface TrackedRequest {
  readonly url: string;
  readonly method: string;
  readonly start: number;
  readonly end: number | null;
  readonly busy: number | null;
}

// Page side: waits a frame at a time, on the real frame freeze kept,
// until no tracked request is in flight or `timeoutMs` passed, then
// returns the requests since the last read and the time, and moves
// the mark past them, so a second hold reads only newer ones. Null
// when nothing tracks requests.
async function readRequestsInPage(timeoutMs: number): Promise<unknown> {
  const state: unknown = Reflect.get(
    globalThis,
    Symbol.for("plautus.requests"),
  );
  if (typeof state !== "object" || state === null) return null;
  const clock: unknown = Reflect.get(state, "now");
  const now = (): number =>
    typeof clock === "function"
      ? Number(Reflect.apply(clock, undefined, []))
      : performance.now();
  const kept: unknown = Reflect.get(window, "__plautusTimers");
  const keptFrame: unknown =
    typeof kept === "object" && kept !== null
      ? Reflect.get(kept, "requestAnimationFrame")
      : undefined;
  const frame = (done: () => void): void => {
    if (typeof keptFrame === "function")
      Reflect.apply(keptFrame, undefined, [done]);
    else requestAnimationFrame(done);
  };
  const deadline = now() + timeoutMs;
  while (Number(Reflect.get(state, "pending")) > 0 && now() < deadline)
    await new Promise<void>((resolve) => {
      frame(resolve);
    });
  const entries: unknown = Reflect.get(state, "entries");
  if (!Array.isArray(entries)) return null;
  const mark = Number(Reflect.get(state, "mark"));
  Reflect.set(state, "mark", entries.length);
  return { now: now(), requests: entries.slice(mark) };
}

const isTime = (value: unknown): value is number | null =>
  value === null || typeof value === "number";

function isTracked(value: unknown): value is TrackedRequest {
  const field = (name: string): unknown => Reflect.get(Object(value), name);
  return (
    typeof field("url") === "string" &&
    typeof field("method") === "string" &&
    typeof field("start") === "number" &&
    isTime(field("end")) &&
    isTime(field("busy"))
  );
}

// The requests the tracker saw since the last read, once none is
// in flight or `timeoutMs` passed, with the page's time then; null
// when the page doesn't track them.
export async function readRequests(
  page: SettlePage,
  timeoutMs: number,
): Promise<{
  readonly now: number;
  readonly requests: readonly TrackedRequest[];
} | null> {
  const read: unknown = await page.evaluate(readRequestsInPage, timeoutMs);
  if (read === null) return null;
  const now: unknown = Reflect.get(Object(read), "now");
  const requests: unknown = Reflect.get(Object(read), "requests");
  if (
    typeof now !== "number" ||
    !Array.isArray(requests) ||
    !requests.every((entry) => isTracked(entry))
  )
    throw new Error("plautus: the request tracker returned no requests");
  return { now, requests };
}

const GLOB_SPECIAL = /[.+^${}()|[\]\\?]/g;

// A URL glob as `fail=` and the `feedback` rule's `include` take it:
// `*` within a path segment, `**` across them. One that starts with
// `/` matches that path on any origin, with any query after it, since
// a test server takes a new port each run.
export function urlPattern(glob: string): RegExp {
  const source = glob
    .replace(GLOB_SPECIAL, "\\$&")
    .replace(/\*\*|\*/g, (stars) => (stars === "**" ? ".*" : "[^/]*"));
  return glob.startsWith("/")
    ? new RegExp(`^[a-z][a-z\\d+.-]*://[^/]+${source}(?:[?#].*)?$`, "i")
    : new RegExp(`^${source}$`);
}

// Waits the page's fonts, the images in or near the viewport
// (decoded, not just fetched), its finite animations, and two
// requestAnimationFrames, in one evaluate. An animation
// whose end time is not a finite number never blocks the
// wait: it is either infinite, or has no effect to end.
// With `timers`, it first waits until no timeout the timer tracker
// saw is pending and the animations they started have ended.
// Each wait caps at `timeoutMs` (default 1,000), so a
// slow font or a long animation cannot hang the suite.
export async function settlePage(
  page: SettlePage,
  options: SettleOptions = {},
): Promise<void> {
  if (options.finish === true) await page.evaluate(finishInPage);
  const timeout = options.timeoutMs ?? SETTLE_TIMEOUT_MS;
  await page.evaluate(
    async (arg: {
      readonly timeoutMs: number;
      readonly timers: boolean;
    }): Promise<void> => {
      const { timeoutMs } = arg;
      // The clock's own timers never fire unless run, so wait on the real
      // ones freeze kept before the clock replaced them.
      const kept: unknown = Reflect.get(window, "__plautusTimers");
      const keep = (name: string): unknown =>
        typeof kept === "object" && kept !== null
          ? Reflect.get(kept, name)
          : undefined;
      const keptTimeout = keep("setTimeout");
      const keptFrame = keep("requestAnimationFrame");
      // Marked, since the timer tracker would otherwise count settle's own
      // caps as delays the page has pending.
      const mark = Symbol.for("plautus.settle");
      const after = (ms: number, done: () => void): void => {
        const own = (): void => done();
        Reflect.set(own, mark, true);
        if (typeof keptTimeout === "function") {
          Reflect.apply(keptTimeout, undefined, [own, ms]);
        } else {
          setTimeout(own, ms);
        }
      };
      const frame = (done: () => void): void => {
        if (typeof keptFrame === "function") {
          Reflect.apply(keptFrame, undefined, [done]);
        } else {
          requestAnimationFrame(done);
        }
      };
      const finiteAnimations = (): Animation[] =>
        document.getAnimations().filter((animation) => {
          const end = animation.effect?.getComputedTiming().endTime;
          return typeof end === "number" && Number.isFinite(end);
        });
      if (document.fonts) {
        await Promise.race([
          document.fonts.ready.then(() => undefined).catch(() => undefined),
          new Promise<void>((resolve) => {
            after(timeoutMs, resolve);
          }),
        ]);
      }
      // A script can add an image after the load event goto waits
      // for. A lazy image far below the viewport never loads until
      // scrolled to, so only images within one viewport of it count.
      const reach = window.innerHeight * 2;
      const pending = Array.from(document.images).filter((image) => {
        if (image.complete && image.naturalWidth > 0) return false;
        if (image.getAttribute("src") === null && image.srcset === "")
          return false;
        const rect = image.getBoundingClientRect();
        return rect.top < reach && rect.bottom > -reach;
      });
      if (pending.length > 0) {
        await Promise.race([
          // eslint-disable-next-line no-restricted-syntax -- page side: images in view are few
          Promise.all(
            pending.map((image) => image.decode().catch(() => undefined)),
          ),
          new Promise<void>((resolve) => {
            after(timeoutMs, resolve);
          }),
        ]);
      }
      if (arg.timers) {
        const tracker: unknown = Reflect.get(window, "__plautusPending");
        const timeouts: unknown =
          typeof tracker === "object" && tracker !== null
            ? Reflect.get(tracker, "pending")
            : undefined;
        if (!(timeouts instanceof Map)) {
          throw new Error(
            "plautus: settle(page, { timers: true }) needs watch(page) before the first goto",
          );
        }
        let expired = false;
        const expiry = new Promise<void>((resolve) => {
          after(timeoutMs, () => {
            expired = true;
            resolve();
          });
        });
        // A timeout can start a transition, and a transition's end can
        // set another timeout, so both are read until neither is left.
        while (!expired) {
          if (timeouts.size > 0) {
            await new Promise<void>((resolve) => {
              frame(resolve);
            });
            continue;
          }
          const running = finiteAnimations().filter(
            (animation) => animation.playState === "running",
          );
          if (running.length === 0) break;
          await Promise.race([
            // eslint-disable-next-line no-restricted-syntax -- page side: running list is small
            Promise.all(
              running.map((animation) =>
                animation.finished.catch(() => undefined),
              ),
            ),
            expiry,
          ]);
        }
      }
      const finite = finiteAnimations();
      if (finite.length > 0) {
        await Promise.race([
          // eslint-disable-next-line no-restricted-syntax -- page side: finite list is small
          Promise.all(
            finite.map((animation) =>
              animation.finished.catch(() => undefined),
            ),
          ),
          new Promise<void>((resolve) => {
            after(timeoutMs, resolve);
          }),
        ]);
      }
      await new Promise<void>((resolve) => {
        frame(() => {
          frame(() => resolve());
        });
      });
    },
    { timeoutMs: timeout, timers: options.timers === true },
  );
}

// Waits until `scroller` holds still: its scroll offsets, its scroll
// size, and the box of everything in it read the same for two frames
// in a row. A scroll event lands a frame after the scroll, and a
// virtual list renders, measures, and corrects over the frames after
// that. Caps at `timeoutMs` (default 1,000).
export async function settleScroll(
  scroller: SettleLocator,
  options: Pick<SettleOptions, "timeoutMs"> = {},
): Promise<void> {
  await scroller.evaluate(
    (element: Element, timeoutMs: number): Promise<void> =>
      new Promise<void>((resolve) => {
        // The real frame and timer freeze kept, since a frozen
        // clock's own never fire unless run.
        const kept: unknown = Reflect.get(window, "__plautusTimers");
        const keep = (name: string): unknown =>
          typeof kept === "object" && kept !== null
            ? Reflect.get(kept, name)
            : undefined;
        const keptFrame = keep("requestAnimationFrame");
        const keptTimeout = keep("setTimeout");
        const frame = (done: () => void): void => {
          if (typeof keptFrame === "function") {
            Reflect.apply(keptFrame, undefined, [done]);
          } else {
            requestAnimationFrame(done);
          }
        };
        let expired = false;
        const own = (): void => {
          expired = true;
        };
        Reflect.set(own, Symbol.for("plautus.settle"), true);
        if (typeof keptTimeout === "function") {
          Reflect.apply(keptTimeout, undefined, [own, timeoutMs]);
        } else {
          setTimeout(own, timeoutMs);
        }
        const read = (): string =>
          [
            element.scrollTop,
            element.scrollLeft,
            element.scrollHeight,
            element.scrollWidth,
            ...Array.from(element.querySelectorAll("*"), (node) => {
              const box = node.getBoundingClientRect();
              return `${box.left},${box.top},${box.width},${box.height}`;
            }),
          ].join("|");
        let last = read();
        let still = 0;
        const tick = (): void => {
          const now = read();
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 2 || expired) resolve();
          else frame(tick);
        };
        frame(tick);
      }),
    options.timeoutMs ?? SETTLE_TIMEOUT_MS,
  );
}

/** A page `settle` waits on: it has `goto`, which a locator lacks. */
export interface SettleTargetPage extends SettlePage {
  goto(url: string): Promise<unknown>;
}

/**
 * Waits until `target` holds still. A page waits on its fonts, images in
 * view, finite animations and a frame, and with `timers`, on the timeouts
 * the page set since `watch(page)`. A locator waits until its scroll
 * offsets, scroll size and contents read the same for two frames, as a
 * virtual list does once it has rendered what a scroll brought in; it
 * reads only `timeoutMs`. Each wait caps at `timeoutMs` (default 1,000).
 */
export async function settle(
  target: SettleTargetPage | SettleLocator,
  options: SettleOptions = {},
): Promise<void> {
  if ("goto" in target) await settlePage(target, options);
  else await settleScroll(target, options);
}
