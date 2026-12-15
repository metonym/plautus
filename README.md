# plautus

UI quality checks for statius: design rules, visual diffs, a11y, speed.

plautus adds matchers to statius's `expect` for the two halves of
building a UI.
Design rules hold from the first run, before anything is accepted:
edges and baselines line up, text fits, nothing covers a control,
targets are big enough, spacing and colors come from your tokens.
Each rule names the principle it comes from,
so a failure says why it matters:

```text
expect(received).toBeAligned(options)
✗ 1 of 2 elements off the baseline edge

  body > div.row:nth-of-type(1) > button:nth-of-type(2): baseline at 47px, 3px from body > div.row:nth-of-type(1) > button:nth-of-type(1) at 44px

  edges that line up read as one group; one a pixel off reads as a mistake
  Alignment (Gestalt continuity)
```

Baselines then hold a page to what it looked like when you last accepted
it: its pixels, the box and styles of each node you mark, its aria tree,
and how fast it answers.
After that, a design-token change fails naming the node and what it did:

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

test("design rules", async ({ page }) => {
  await parity(page).toFitText();
  await parity(page).toBeClickable();
  await parity(page).toHaveTargetSize();
  await parity(page.locator("nav a")).toBeAligned({ edge: "baseline" });
});
```

```json
{
  "scripts": {
    "e2e": "statius test --base-url http://localhost:5173 --serve \"bun run dev\""
  }
}
```

Without a test file, the CLI runs the page-wide rules on a page in a
real browser and reports every finding at once:

```sh
bunx plautus check http://localhost:5173
bunx plautus check http://localhost:5173 --json --sweep 320
bunx plautus why pitch
```

Install plautus and statius first, as above:
`bunx` runs the local plautus when one is installed,
and `check` loads statius from beside it.
Without a local install, `bunx` downloads an isolated copy instead;
`--help` and `why` work there, and `check` exits 2 naming the install.

Exit 0 is a passing verdict, 1 a failing one
(findings, baseline drift, a missing baseline in CI, or a findings or
layout-shift budget run over), and 2 is called wrong.
`plautus.config.ts` holds the pages, tokens, and scoped rules;
see
[the CLI docs](https://github.com/metonym/plautus/blob/master/docs/cli.md).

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

- [Philosophy](https://github.com/metonym/plautus/blob/master/docs/philosophy.md):
  why rules enforce what skills only advise, and where the boundary is
- [Enforcing design](https://github.com/metonym/plautus/blob/master/docs/enforcing.md):
  the adoption ladder, CI gates, and an agent instructions template
- [CLI](https://github.com/metonym/plautus/blob/master/docs/cli.md):
  `plautus check` and `why`, config, formats, exit codes
- [Design rules](https://github.com/metonym/plautus/blob/master/docs/rules.md):
  alignment, proximity, rhythm, legibility, reflow, operability,
  stability and fidelity, by principle, and sweeps across widths,
  themes, text spacing and long text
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
