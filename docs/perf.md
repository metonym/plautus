# Performance gates

A performance gate measures frames, scrolling and interaction latency in
the page and fails a run that goes past its budget.
It lives in `plautus/perf`, apart from the root so a suite that times
nothing doesn't load it.

`sampleFrames`, `sampleScrollFrames`,
and `sampleLatency` sample in-page `requestAnimationFrame` deltas in one
evaluate, and `summarizeFrames` reports the median, the 95th percentile,
and the long frames past 50 ms:

```ts
import {
  sampleLatency,
  sampleScrollFrames,
  summarizeFrames,
} from "plautus/perf";

const frames = await sampleScrollFrames(page, { durationMs: 2_000 });
const stats = summarizeFrames(frames);
stats.median; // ms
stats.p95; // ms
stats.longFrames; // over 50 ms
```

`toLatency` and `toScrollFrames`, from `perfMatchers`,
hold those numbers to a budget.
With no budget they hold to the defaults: median 50 ms, p95 100 ms,
at most 5 long frames; `{}` means no caps.
A failing budget fails loudly with the measured numbers:

```ts
import { perfMatchers } from "plautus/perf";
import { expect as base } from "statius";

const expect = base.extend(perfMatchers);
expect(frames).toLatency({ maxMedian: 25, maxP95: 60 });
expect(frames).toScrollFrames({ maxP95: 60, maxLong: 40 });
```

The message names the verdict, the median, the p95, the mean, the max,
the long count, and the caps.

Scroll frames from a long thread and a run of input latencies are
synthetic samples in the unit suite:
each shows a passing budget and a failing budget with its measured
numbers, and the browser suite prints the live median
and p95 after sampling a tall scrollable page.

## Real input

The samplers above time a style write, not an input.
`sampleInteractions` drives real input instead:
`page.mouse.click` at a target's center,
and `page.keyboard.type` or `press` into a focused target.
It reads what the browser measured: Event Timing entries over 16 ms,
grouped by `interactionId`, and Long Animation Frames.

```ts
import { sampleInteractions } from "plautus/perf";

const report = await sampleInteractions(
  page,
  [{ click: "#save" }, { type: "hello", target: "#title" }, { press: "Enter" }],
  { cpuThrottle: 4 },
);
report.worst; // the slowest interaction, ms
report.p98; // INP's estimate: skips one slowest per 50 interactions
report.longFrames; // count, worst frame and its script, blocking ms
await expect(report).toLatency();
```

`toLatency` takes the report, so the default budget applies:
one latency per interaction, the longest entry's duration.
Event Timing has no entry under 16 ms,
so such an interaction counts at 16, an upper bound.
A failure names the three slowest interactions with their input delay,
processing, and presentation, and the worst long frame's script:

```text
✗ Interactions too slow: worst 144 ms · budget 50 ms median, 100 ms at p95

  click button#go  144 ms  input 0 · handler 122 · paint 22

  1 long frame, worst 146 ms in BUTTON#go.onclick (121 ms) · 96 ms blocking
```

The report has its own shape (names, frames, what is unavailable),
but its latencies are what `toLatency` already budgets,
so there is no separate interaction matcher.
A report with no interactions fails, as does one without Event Timing.

`cpuThrottle` slows the main thread through CDP
`Emulation.setCPUThrottlingRate` and resets it to 1 after,
even when a step throws.
What a browser lacks is in `report.unavailable` with the reason,
and its numbers are `null`, never 0:
WebKit has Event Timing but no Long Animation Frames and no CDP.

Measured on an Apple Silicon Mac at load 1.9 to 2.1, three runs,
two clicks and two keys per page:

| Browser  | Page                      | Interactions                               | Long frames                                      | Throttle 4x on fixed work            |
| -------- | ------------------------- | ------------------------------------------ | ------------------------------------------------ | ------------------------------------ |
| Chromium | handlers only count       | clicks 32-40 ms, keys 16-32 ms or under 16 | none                                             | 3.7-4.3 ms to 15.3-15.6, back to 3.5 |
| Chromium | handlers busy-wait 120 ms | 120-144 ms, budget fails                   | 4 per run, worst 144-147 ms, `BUTTON#go.onclick` |                                      |
| WebKit   | handlers only count       | 16-40 ms, some under 16                    | unavailable                                      | unavailable                          |
| WebKit   | handlers busy-wait 120 ms | 120-128 ms, budget fails                   | unavailable                                      | unavailable                          |

Headless WebKit draws every 33 ms (idle rAF median),
so a no-op click waits up to two frames for its next paint
(64-80 ms in other runs); hold WebKit to its own budget
or gate on Chromium.

## Memory and warm parity

`measureWarmRows(page, urls)` navigates,
settles and shoots each URL on one warm page
and times the run's measured RSS before and after,
the test process's and the page's browser's:

```ts
import { measureWarmRows } from "plautus/perf";

const report = await measureWarmRows(page, urls);
report.wallMs; // ms for the rows
report.rowsPerMin; // rows per minute from that wall
report.rssBeforeMb; // measured RSS, in megabytes
report.rssAfterMb;
report.rssDeltaMb;
report.browserBeforeMb; // the browser's process tree RSS, in megabytes
report.browserAfterMb;
report.browserReason; // why a browser number is null, else null
```

`formatWarmReport(report)` prints the same numbers as a table.
The RSS, heap, browser and free disk come from statius's own measurers;
the browser's is statius's `measureBrowserMb(page)`,
the number `statius test --mem-mb` adds to the test process's.
A page statius didn't make, or a browser it can't measure,
reports `null` with the reason, never 0.
To hold a test process and its browser to a budget,
use statius's `checkRunMemBudget(testMb, browser, budgetMb)`,
the check `statius test --mem-mb` runs,
or `checkMemBudget(measuredMb, budgetMb)` for one number.

From the browser suite, measured: 56 rows on one warm page,
each one navigating to a page with a 0.2 s fade, settling it,
and taking a screenshot:

| Rows | Wall ms | Rows/min | RSS before MiB | RSS after MiB | RSS delta MiB | Browser before MiB | Browser after MiB | Heap after MiB | Free disk MiB |
| ---- | ------- | -------- | -------------- | ------------- | ------------- | ------------------ | ----------------- | -------------- | ------------- |
| 56   | 12041   | 279      | 32.94          | 22.25         | -10.69        | 243.83             | 396.03            | 1.62           | 16050.16      |

Fifty six rows at the old 1,800 ms sleep take 100.8 seconds;
the same rows settling take about twelve, at roughly 279 rows a minute,
since each row waits out its fade, with the test process's RSS falling
10.69 MB as its heap is reused.
The browser is the real cost: Chromium's processes hold 244 MB before
the rows and 396 MB after them.
statius's own 56-row daemon figure is faster because its rows only
navigate and shoot, with nothing to settle.
The numbers are the suite's own: RSS is `process.memoryUsage` RSS,
the browser's is `ps` over Chromium's processes,
free disk is the filesystem's, all read while the rows shoot,
never guessed.

## Related

- [Page capture](pages.md)
- [Request order](request-order.md)
