// Parity shoot: the screenshot path that settles instead
// of sleeping. Each row navigates, settles, then shoots,
// so rows that would each sleep a fixed 1,800 ms now wait
// only until fonts, finite animations, and a frame land.

import type { SettlePage } from "./settle.ts";
import { settlePage } from "./settle.ts";

/** Options for `shootPage` and `shootRows`. */
export interface ShootOptions {
  /** Per wait cap inside `settlePage`. Default 1,000. */
  readonly timeoutMs?: number;
  /** Viewport to set before navigating, when given. */
  readonly viewport?: { readonly width: number; readonly height: number };
  /** Shoot the whole page when true. */
  readonly fullPage?: boolean;
}

/** The slice of a page `shootPage` needs. */
export interface ShootPage extends SettlePage {
  goto(url: string, options?: { readonly timeout?: number }): Promise<unknown>;
  screenshot(options?: { readonly fullPage?: boolean }): Promise<Buffer>;
  setViewportSize(size: {
    readonly width: number;
    readonly height: number;
  }): Promise<void>;
}

/**
 * Navigates to `url`, settles the page, and returns its
 * screenshot bytes. The settle, not a fixed sleep, is
 * what makes the bytes repeatable across runs.
 */
export async function shootPage(
  page: ShootPage,
  url: string,
  options: ShootOptions = {},
): Promise<Buffer> {
  if (options.viewport) {
    await page.setViewportSize(options.viewport);
  }
  await page.goto(url);
  await settlePage(page, options);
  return page.screenshot(options.fullPage ? { fullPage: true } : {});
}

/**
 * Shoots each URL in order, settling before each shot.
 * Rows run one at a time on one page, in suite order,
 * so the suite wall time is the sum of settle waits.
 */
export async function shootRows(
  page: ShootPage,
  urls: readonly string[],
  options: ShootOptions = {},
): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for (const url of urls) {
    out.push(await shootPage(page, url, options));
  }
  return out;
}
