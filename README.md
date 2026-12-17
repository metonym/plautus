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
expect(received).toHold("aligned", options)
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
  <img alt="statius test after a design-token change: toMatchBaseline passes the aria tree, fails the pixels at 0.47% with a diff sheet, and names in the layout the card's width, height, radius 8 to 6 px and padding 16 to 20 px, the price's offset and gray, and the search box moved 8 px; toHold('contrast') fails the price at 2.85:1 against 4.5:1" src="https://raw.githubusercontent.com/metonym/plautus/master/.github/assets/drift-light.svg">
</picture>

That's one card restyled by a token change: radius, padding,
and a lighter gray.
Its aria tree, which didn't change, passed.

## Quick start

```sh
bun add -d plautus statius
bunx statius install chromium
```

Mark each node a layout check holds with `data-plautus`,
as `<article data-plautus="card">`, then:

```ts
// tests/home.spec.ts
import { expect, settle, test } from "plautus/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await settle(page);
});

// Named after the test: __plautus__/home.spec.ts/home.*
test("home", async ({ page }) => {
  await expect(page).toMatchBaseline();
});

test("contrast", async ({ page }) => {
  await expect(page).toHold("contrast");
});

test("design rules", async ({ page }) => {
  await expect(page).toHold(["fits", "clickable", "target"]);
  await expect(page.locator("nav a")).toHold("aligned", { edge: "baseline" });
});
```

```json
{
  "scripts": {
    "e2e": "statius test --base-url http://localhost:5173 --serve \"bun run dev\""
  }
}
```

`plautus/test` is statius's `test` and its `expect` with every plautus
matcher on it, the perf and request order ones included,
and every function `plautus` exports.
For an `expect` of your own, extend it with `matchers` from `plautus`,
`perfMatchers` from `plautus/perf` and `orderMatchers`
from `plautus/order`:

```ts
import { matchers } from "plautus";
import { expect as base } from "statius/test";

const expect = base.extend(matchers);
```

Outside `expect`, `hold` throws as `toHold` does,
`audit` returns the findings as data, for a script or an agent,
and `sweep` holds the rules across widths and settings to one baseline,
in the tokens the CLI's `--sweep` takes, named after the running test,
or by `name` outside one:

```ts
import { audit, sweep } from "plautus";

const findings = await audit(page, ["overflow", "contrast"]);
await sweep(page, { name: "home", variants: [1280, 320, "1280 forced"] });
```

Without a test file, the CLI runs the page-wide rules on a page in a
real browser and reports every finding at once;
`--clean` also fails on a console error, an uncaught exception,
or a request that failed or answered 400 or above as the page loads:

```sh
bunx plautus check http://localhost:5173
bunx plautus check http://localhost:5173 --clean --json --sweep 320
bunx plautus why pitch
```

Install plautus and statius first, as above:
`bunx` runs the local plautus when one is installed,
and `check` loads statius from beside it.
Without a local install, `bunx` downloads an isolated copy instead;
`--help` and `why` work there, and `check` exits 2 naming the install.

Exit 0 is a passing verdict, 1 a failing one
(findings, problems while loading under `--clean`, baseline drift, a
missing baseline in CI, or a findings or layout-shift budget run over),
and 2 is called wrong.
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

- [API](https://github.com/metonym/plautus/blob/master/docs/api.md):
  every export of each entry, and which to use for a task
- [Philosophy](https://github.com/metonym/plautus/blob/master/docs/philosophy.md):
  why rules enforce what skills only advise, and where the boundary is
- [Enforcing design](https://github.com/metonym/plautus/blob/master/docs/enforcing.md):
  the adoption ladder, CI gates, and an agent instructions template
- [CLI](https://github.com/metonym/plautus/blob/master/docs/cli.md):
  `plautus check` and `why`, config, formats, exit codes
- [Design rules](https://github.com/metonym/plautus/blob/master/docs/rules.md):
  alignment, proximity, rhythm, legibility, reflow, operability,
  stability and fidelity, by principle, and sweeps across widths,
  themes, text spacing, long text, fonts, networks and a page's cases
- [Image comparison](https://github.com/metonym/plautus/blob/master/docs/images.md):
  `toMatchBaseline` on pixels, tolerance, masks, diff sheets
- [Baselines on disk](https://github.com/metonym/plautus/blob/master/docs/baselines.md):
  where they live, CI, updates
- [Layout checks](https://github.com/metonym/plautus/blob/master/docs/layout.md):
  `[data-plautus]` nodes, snapshots, hashes, tolerance
- [Accessibility checks](https://github.com/metonym/plautus/blob/master/docs/a11y.md):
  contrast, axe, aria templates, what live regions announce
- [Page capture](https://github.com/metonym/plautus/blob/master/docs/pages.md):
  settling, freezing, tall pages, host pages
- [Performance gates](https://github.com/metonym/plautus/blob/master/docs/perf.md):
  frames, scrolling, interaction latency, memory
- [Request order](https://github.com/metonym/plautus/blob/master/docs/request-order.md):
  fast typing in order, the latest response shown, one send per action
- [Clean runs](https://github.com/metonym/plautus/blob/master/docs/watch.md):
  console errors, uncaught exceptions and failed requests
  while a test runs
- [SwiftUI against web](https://github.com/metonym/plautus/blob/master/docs/native.md):
  SwiftUI views rendered headlessly, and web twins held to them
