# Page capture

Page capture is the work before a screenshot: settle what moves,
freeze what varies, and shoot pages of any height the same way
every run.

## Settle

`settlePage(page)` ends fixed sleeps before a shot: it waits fonts,
finite animations, and two animation frames in one evaluate,
then the shot repeats across runs.

```ts
import { settlePage } from "plautus";

await page.goto("/card.html");
await settlePage(page);
const png = await page.screenshot();
```

Only finite animations block the wait:
one whose end time is not a finite number, an infinite CSS animation,
is skipped, and each wait caps at 1,000 ms,
so a slow font cannot hang the suite.

```ts
await settlePage(page, { timeoutMs: 2_000 });
```

`screenshot` after a settle replaces the old pattern:

```ts
await page.waitForTimeout(1_800); // fixed sleep
const png = await page.screenshot();
```

`shootPage(page, url)` navigates, settles, and shoots in one call,
and `shootRows(page, urls)` shoots each row in order.
Fifty six rows each sleeping 1,800 ms take 100.8 seconds;
the same rows settling take about a quarter of that.

## Deterministic freeze

`freezePage(page, options)` pins a parity run so the same page reads,
draws, and shoots the same bytes on every run.
Call it before the first `goto`.

```ts
import { freezePage, readLens } from "plautus";

await freezePage(page, { theme: "dark" });
await page.goto("/lens.html"); // a page with <canvas id="lens">
const read = await readLens(page);
read.hash; // same hex on every run
```

It pins:

- **The clock.**
  statius's `page.clock` is installed at `time`
  (default `FREEZE_TIME`, 2025-01-01T00:00:00Z), so `Date.now()`,
  `new Date()`, and `performance.now()` read the same on every run.
  `performance.now()` counts from the install, at 0.
  Timers, frames, and idle callbacks fire only when the test runs the
  clock: `await page.clock.runFor(1000)`.
- **Randomness.**
  `Math.random` is mulberry32 seeded with `seed`
  (default `FREEZE_SEED`), the same sequence in every document.
- **The caret.**
  Every element gets `caret-color: transparent`,
  so a focused input looks the same whenever the shot lands.
- **Media.**
  `theme` (`"light"` by default, or `"dark"`) is emulated as
  `prefers-color-scheme`, with reduced motion, no forced colors,
  and no extra contrast.
- **The viewport.**
  1280 by 720.
- **The network.**
  The page's own origin goes through:
  `baseURL`, or the origin of the first request,
  the document `goto` opens.
  `allow` adds origins.
  Every other origin is aborted, or answered 204 with no body
  under `external: "empty"`.
- **Fonts.**
  They load as the page asks.
  To pin a font a CDN serves, map its URL to a local
  file:
  `fonts: [{ url: "https://fonts.example.com/**/inter.woff2", path: "fonts/inter.woff2" }]`.
  The URL is a glob, as `page.route` takes, or a RegExp;
  the file's extension sets the content type,
  and the response allows any origin, as a font needs.

The clock leaves a few things real: calling `Date()` without `new`,
`Intl.DateTimeFormat#format()` without a date,
`document.timeline` and so the CSS and Web Animations clock,
`performance.timeOrigin`, and `Event#timeStamp`.
Workers keep their own clocks.

`finishAnimations(page)` jumps every finite CSS and Web animation to its
end and pauses every infinite one at time 0.
`readLens` runs it and `settlePage` before reading;
call it yourself before a `page.screenshot()`.
`settlePage` waits on the real timers under a frozen clock,
so it never waits on the clock's held ones.

`readLens(page, { selector })` reads the canvas the page drew
(`#lens` by default) as PNG bytes, raw RGBA, and a SHA-256 hash.
It never draws on the canvas, so the hash is the page's own drawing.

Run with `STATIUS_FREEZE=1` so statius launches Chromium on its
`FREEZE_CHROME_ARGS`: WebGL on SwiftShader, autoplay, sRGB,
font rendering, and the compositor.
The flags live in statius alone, so there's no second copy to drift.

Each step is its own export too: `freezeMedia`, `freezeViewport`,
`freezeInitScript` (seed and caret), `freezeClock`, `freezeNetwork`,
and `freezeFonts`.

## Tall pages

A `fullPage` screenshot captures a page past the 16,384 px cap it once
failed at, in one shot.
Neither browser needs a stitcher: Chromium captures beyond the viewport,
and WebKit snapshots a page-coordinate rect.
The browser suite proves it on a page 24,000 px tall:

```ts
import { pngSize } from "plautus";

const png = await page.screenshot({ fullPage: true });
pngSize(png).height; // 24,000 for that page, on Chromium and WebKit
```

`pngSize(png)` reads a PNG's width and height from its header,
the same numbers `sips -g pixelWidth` and `sips -g pixelHeight` report.

## Host page

```ts
import { createTest } from "statius";
import { parityMode } from "plautus";

export const test = createTest(parityMode());
```

`parityMode()` keeps one page for the file and remounts the named
fixture in place on `goto`, as host-page mode does.

## Related

- [Image comparison](images.md)
- [Performance gates](perf.md)
