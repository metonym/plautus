// Settle: one evaluate that waits fonts, images in view, finite
// animations, and a frame, so a screenshot never races a late layout or a
// late image. Infinite animations are skipped, never waited on, and the
// wait caps at timeoutMs. Under a frozen clock it waits on the real
// timers `freeze` kept, since the clock's own never fire unless run.
// With `timers`, it also waits out the timeouts `trackTimers` saw, so a
// hover or close delay that was going to fire has fired.

// A font or animation that never ends can't hold the settle
// past this.
export const SETTLE_TIMEOUT_MS = 1000;

/** Options for `settle`. */
export interface SettleOptions {
  /** Per wait cap for fonts, images, animations, and timers. Default 1,000. */
  readonly timeoutMs?: number;
  /**
   * Also wait until no timeout `trackTimers` saw is pending, and the
   * animations they start have ended. Throws without `trackTimers`.
   * Default false.
   */
  readonly timers?: boolean;
  /**
   * First finish every finite CSS and Web animation and pause every
   * infinite one at time 0, so a shot meets one fixed frame.
   * Default false.
   */
  readonly finish?: boolean;
}

/** The slice of a page `settlePage` needs: one evaluate. */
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

/** The slice of a locator `settleScroll` needs: one evaluate. */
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

/**
 * Tracks the page's pending timeouts, in this document and every one
 * after it, so `settlePage(page, { timers: true })` can wait them out.
 * Call it before the action whose delays count: a timeout set before
 * it isn't seen. Timeouts of 0 ms and those over `maxDelayMs` (default
 * 1,000) aren't tracked. Under statius's clock its timers aren't
 * tracked either: they fire only when the test runs the clock.
 */
export async function trackTimers(
  page: TrackTimersPage,
  options: TrackTimersOptions = {},
): Promise<void> {
  const maxDelayMs = options.maxDelayMs ?? SETTLE_TIMEOUT_MS;
  const source = `(${trackTimersInPage.toString()})(${JSON.stringify(maxDelayMs)});`;
  await page.addInitScript(source);
  await page.evaluate(source);
}

// Waits the page's fonts, the images in or near the viewport
// (decoded, not just fetched), its finite animations, and two
// requestAnimationFrames, in one evaluate. An animation
// whose end time is not a finite number never blocks the
// wait: it is either infinite, or has no effect to end.
// With `timers`, it first waits until no timeout `trackTimers`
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
      // Marked, since trackTimers would otherwise count settle's own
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
            "plautus: settlePage({ timers: true }) needs trackTimers(page) before the action",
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
 * Waits until `target` holds still. A page waits on its fonts, images
 * in view, finite animations and a frame, and with `timers`, on the
 * timeouts `trackTimers` saw. A locator waits until its scroll offsets,
 * scroll size and contents read the same for two frames, as a virtual
 * list does once it has rendered what a scroll brought in; it reads
 * only `timeoutMs`. Each wait caps at `timeoutMs` (default 1,000).
 */
export async function settle(
  target: SettleTargetPage | SettleLocator,
  options: SettleOptions = {},
): Promise<void> {
  if ("goto" in target) await settlePage(target, options);
  else await settleScroll(target, options);
}
