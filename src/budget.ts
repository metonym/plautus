// Warm budgets: shooting rows on one warm page, timed with
// the run's measured RSS, so a report names rows per minute and the
// memory a warm run holds. The test process's RSS comes from
// `process.memoryUsage`, the browser's from its process tree, and
// free disk from the filesystem, all measured, never guessed.
// The measurers are statius's own, loaded when a warm run starts,
// so importing this package doesn't load statius.

import type { WarmOptions, WarmPage } from "./shoot.ts";
import { shootPage } from "./shoot.ts";

const MS_PER_MIN = 60_000;

/** What a warm run measured. */
export interface WarmReport {
  /** The URLs shot, one row each. */
  readonly rows: number;
  /** Wall time in ms to shoot every row, at least 1. */
  readonly wallMs: number;
  /** Rows per minute of `wallMs`, to one decimal. */
  readonly rowsPerMin: number;
  /** The test process's RSS in MiB before the first row. */
  readonly rssBeforeMb: number;
  /** The test process's RSS in MiB after the last row. */
  readonly rssAfterMb: number;
  /** `rssAfterMb` minus `rssBeforeMb`, in MiB to two decimals. */
  readonly rssDeltaMb: number;
  /** The test process's heap in use, in MiB, before the first row. */
  readonly heapBeforeMb: number;
  /** The test process's heap in use, in MiB, after the last row. */
  readonly heapAfterMb: number;
  /** The page's browser's process tree RSS; null when unmeasured. */
  readonly browserBeforeMb: number | null;
  /**
   * The browser's process tree RSS in MiB after the last row; null
   * when unmeasured.
   */
  readonly browserAfterMb: number | null;
  /** Why a browser number is null, or null when both were measured. */
  readonly browserReason: string | null;
  /**
   * Free disk in MiB at the filesystem root after the run; null when
   * the filesystem reports none.
   */
  readonly diskFreeMb: number | null;
}

/**
 * Shoots each URL on one warm page, measuring the test process's
 * RSS and heap and the browser's RSS before and after. Rows per
 * minute come from the wall time, the same number a report prints.
 */
export async function measureWarmRows(
  page: WarmPage,
  urls: readonly string[],
  options: WarmOptions = {},
): Promise<WarmReport> {
  const { freeDiskMb, measureBrowserMb, measureHeapMb, measureRssMb } =
    await import("statius");
  const browserBefore = await measureBrowserMb(page);
  const rssBeforeMb = measureRssMb();
  const heapBeforeMb = measureHeapMb();
  const started = performance.now();
  for (const url of urls) {
    await shootPage(page, url, options);
  }
  const wallMs = Math.max(1, performance.now() - started);
  const rssAfterMb = measureRssMb();
  const heapAfterMb = measureHeapMb();
  const browserAfter = await measureBrowserMb(page);
  return {
    rows: urls.length,
    wallMs,
    rowsPerMin: Math.round((urls.length / (wallMs / MS_PER_MIN)) * 10) / 10,
    rssBeforeMb,
    rssAfterMb,
    rssDeltaMb: Math.round((rssAfterMb - rssBeforeMb) * 100) / 100,
    heapBeforeMb,
    heapAfterMb,
    browserBeforeMb: browserBefore.mb,
    browserAfterMb: browserAfter.mb,
    browserReason: browserAfter.reason ?? browserBefore.reason,
    diskFreeMb: freeDiskMb(),
  };
}

/**
 * A markdown table of one warm report, with the measured numbers
 * the report prints. Numbers come from the report, never invented.
 */
export function formatWarmReport(report: WarmReport): string {
  return [
    "| Rows | Wall ms | Rows/min | RSS before MiB | RSS after MiB | RSS delta MiB | Browser before MiB | Browser after MiB | Heap after MiB | Free disk MiB |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    `| ${report.rows} | ${report.wallMs} | ${report.rowsPerMin} | ${report.rssBeforeMb} | ${report.rssAfterMb} | ${report.rssDeltaMb} | ${report.browserBeforeMb ?? "-"} | ${report.browserAfterMb ?? "-"} | ${report.heapAfterMb} | ${report.diskFreeMb ?? "-"} |`,
  ].join("\n");
}
