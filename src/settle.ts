// Parity settle: one evaluate that waits fonts, images in view, finite
// animations, and a frame, so a screenshot never races a late layout or a
// late image. Infinite animations are skipped, never waited on, and the
// wait caps at timeoutMs. Under a frozen clock it waits on the real
// timers `freezePage` kept, since the clock's own never fire unless run.

/** Cap for the fonts and finite animation wait, in milliseconds. */
export const SETTLE_TIMEOUT_MS = 1000;

/** Options for `settlePage`. */
export interface SettleOptions {
  /** Per wait cap for fonts and finite animations. Default 1,000. */
  readonly timeoutMs?: number;
}

/** The slice of a page `settlePage` needs: one evaluate. */
export interface SettlePage {
  evaluate<R, A = undefined>(
    fn: ((arg: A) => R) | string,
    arg?: A,
  ): Promise<Awaited<R>>;
}

/**
 * Waits the page's fonts, the images in or near the viewport
 * (decoded, not just fetched), its finite animations, and two
 * requestAnimationFrames, in one evaluate. An animation
 * whose end time is not a finite number never blocks the
 * wait: it is either infinite, or has no effect to end.
 * Each wait caps at `timeoutMs` (default 1,000), so a
 * slow font or a long animation cannot hang the suite.
 */
export async function settlePage(
  page: SettlePage,
  options: SettleOptions = {},
): Promise<void> {
  const timeout = options.timeoutMs ?? SETTLE_TIMEOUT_MS;
  await page.evaluate(async (timeoutMs: number): Promise<void> => {
    // The clock's own timers never fire unless run, so wait on the real
    // ones freezePage kept before the clock replaced them.
    const kept: unknown = Reflect.get(window, "__plautusTimers");
    const keep = (name: string): unknown =>
      typeof kept === "object" && kept !== null
        ? Reflect.get(kept, name)
        : undefined;
    const keptTimeout = keep("setTimeout");
    const keptFrame = keep("requestAnimationFrame");
    const after = (ms: number, done: () => void): void => {
      if (typeof keptTimeout === "function") {
        Reflect.apply(keptTimeout, undefined, [done, ms]);
      } else {
        setTimeout(done, ms);
      }
    };
    const frame = (done: () => void): void => {
      if (typeof keptFrame === "function") {
        Reflect.apply(keptFrame, undefined, [done]);
      } else {
        requestAnimationFrame(done);
      }
    };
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
    const finite = document.getAnimations().filter((animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      return typeof end === "number" && Number.isFinite(end);
    });
    if (finite.length > 0) {
      await Promise.race([
        // eslint-disable-next-line no-restricted-syntax -- page side: finite list is small
        Promise.all(
          finite.map((animation) => animation.finished.catch(() => undefined)),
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
  }, timeout);
}
