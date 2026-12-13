# plautus

Visual regression checks for statius: pixels, layout, a11y, speed.

plautus adds matchers to statius's `expect` that hold a page to what it
looked like when you last accepted it:
its pixels, the box and styles of each node you mark,
its contrast and aria tree, and how fast it answers.
The first run writes the baselines beside your tests;
after that, a design-token change fails naming the node and what it did.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/metonym/plautus/master/.github/assets/drift-dark.svg">
  <img alt="statius test after a design-token change: the aria tree passes; toMatchScreenshot fails at 0.47% of pixels with its diff sheet; toMatchLayoutHash names the card's width, height, radius 8 to 6 px and padding 16 to 20 px, the price's offset and gray, and the search box moved 8 px; toHaveContrast fails the price at 2.85:1 against 4.5:1" src="https://raw.githubusercontent.com/metonym/plautus/master/.github/assets/drift-light.svg">
</picture>

That's one card restyled by a token change: radius, padding,
and a lighter gray.
Its aria tree, which didn't change, passed.

## Quick start

```sh
bun add -d plautus statius
bunx statius install chromium
```

Mark each node a layout check holds with `data-parity`,
as `<article data-parity="card">`, then:

```ts
// tests/home.spec.ts
import { expect, test } from "statius/test";
import { parityMatchers, settlePage } from "plautus";

const parity = expect.extend(parityMatchers);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await settlePage(page);
});

test("pixels", async ({ page }) => {
  await parity(page).toMatchScreenshot("home");
});

test("layout", async ({ page }) => {
  await parity(page).toMatchLayoutHash({ name: "home" });
});

test("aria tree", async ({ page }) => {
  await parity(page).toMatchAriaTemplate({ name: "home" });
});

test("contrast", async ({ page }) => {
  await parity(page).toHaveContrast();
});
```

```json
{
  "scripts": {
    "e2e": "statius test --base-url http://localhost:5173 --serve \"bun run dev\""
  }
}
```

The first run writes each baseline under `tests/__plautus__/`,
prints a line for each, and passes: commit them.
The run exits 1 when a check fails.
With `CI` set, a missing baseline fails instead of being written.

## Common tasks

```sh
# run every check
bun run e2e
# accept the changes: rewrite only the baselines that moved
PLAUTUS_UPDATE=1 bun run e2e
# check as CI does: a missing baseline fails
CI=1 bun run e2e
# check WebKit, against its own baselines
bun run e2e --browser webkit
# one test file
bun run e2e tests/home.spec.ts
```

Image and layout baselines are kept per browser and platform,
as `home.chromium-linux.png`, since fonts render differently on each:
commit the ones your CI runs.
Diff sheets and received files go to `.plautus/`; ignore it.

## Docs

The pages ship in the package, under `node_modules/plautus/docs/`.

- [Image comparison](https://github.com/metonym/plautus/blob/master/docs/images.md):
  `toMatchScreenshot`, `toMatchImage`, tolerance, masks, diff sheets
- [Baselines on disk](https://github.com/metonym/plautus/blob/master/docs/baselines.md):
  where they live, CI, updates
- [Layout checks](https://github.com/metonym/plautus/blob/master/docs/layout.md):
  `[data-parity]` nodes, snapshots, hashes, tolerance
- [Accessibility checks](https://github.com/metonym/plautus/blob/master/docs/a11y.md):
  contrast, axe, aria templates, emulated media
- [Page capture](https://github.com/metonym/plautus/blob/master/docs/pages.md):
  settling, freezing, tall pages, host pages
- [Performance gates](https://github.com/metonym/plautus/blob/master/docs/perf.md):
  frames, scrolling, interaction latency, memory
- [Request order](https://github.com/metonym/plautus/blob/master/docs/request-order.md):
  fast typing in order, the latest response shown
- [SwiftUI against web](https://github.com/metonym/plautus/blob/master/docs/native.md):
  SwiftUI views rendered headlessly, and web twins held to them
