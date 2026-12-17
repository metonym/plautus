# Baselines on disk

A baseline is the expected image, layout or aria tree `toMatchBaseline`
reads from a file beside the test, written by the first run
and committed.
One name holds all of a page's, and without one the running test
names it:

```ts
test("home", async ({ page }) => {
  await page.goto("/");
  await expect(page).toMatchBaseline();
});
```

Each of these holds one test's baseline:

```ts
await expect(page).toMatchBaseline({ pixels: false });
await expect(page).toMatchBaseline({ layout: true });
await expect(page.locator(".card")).toMatchBaseline();
await expect(png).toMatchBaseline("home");
```

A page holds its aria tree and pixels,
and its layout when it has `[data-plautus]` nodes
or a layout baseline already exists.
`false` leaves one out; naming any `true` holds only those named,
so `{ layout: true }` holds the layout alone.
A locator and PNG bytes hold pixels alone, a layout snapshot its layout,
and an aria string its tree.
A page that breaks two baselines fails once, naming both.
The pixel options (`maxDiffsPercent`, `mask`, …)
and the layout's (`tolerancePx`, `properties`) sit flat beside them.

For `tests/home.test.ts` they live under
`tests/__plautus__/home.test.ts/`: `home.chromium-darwin.png`,
`home.chromium-darwin.layout.json` (the `[data-plautus]` nodes, sorted
by id), and `home.aria.yml`
(the aria snapshot, used as a template, so a regex name or fewer
children written by hand still holds).
An image or layout baseline is kept per browser and platform,
since fonts rasterize and measure differently on each,
so a baseline written on a Mac doesn't fail Chromium on Linux CI:
commit one per runner.
`variant` names another key, and `variant: ""` shares one file.

- Missing, locally: the received value is written as the baseline
  and the matcher passes; commit the file.
  Each written file prints a line on stderr,
  so a first run doesn't look like one that held every baseline.
- Missing, with `CI` set: the matcher fails naming the path,
  so CI never passes on an expectation it wrote that run.
- Mismatch: the matcher fails naming the baseline and an artifact under
  `tests/.plautus/artifacts/home.test.ts/`: `home.diff.png`
  (the diff sheet), `home.received.layout.json`,
  or `home.received.aria.yml`.
  The baseline is left as it was.
- `PLAUTUS_UPDATE=1 bun test`: every named baseline that changed is
  rewritten from the received value and passes,
  with a line on stderr naming it and what changed;
  one that held is left as it was.
  `bun test -u` doesn't reach the test process, so it can't.

## Names

Without a name, a baseline takes the running test's:
its describe titles and its own, lowercase,
each run of other characters a `-`, so `test.describe("Checkout")` with
`test("pays with a card")` holds `checkout-pays-with-a-card`.
Accents drop to their letter; a title past 100 characters keeps its
start and a hash of the whole.
`sweep` names its baseline the same way.
Retitling a test renames its baseline: the next run writes a fresh one,
and the old file stays until you delete it.

Pass a name, used as written, when the title can't give one:

- A test holds a second state, as after a
  click: `toMatchBaseline("saved")`.
  A second unnamed call in one test throws, asking for a name,
  rather than numbering the second, since a number shifts every later
  baseline when a call is added above it.
  So does a loop or a helper that holds a baseline more than once.
- The call runs outside a test, as in a script or a `beforeAll`:
  it throws before reading the page.
- Two tests in a file share a title: the later one throws.
  Two such tests side by side read as one test retried,
  as Bun runs a retry or a repeat, and share one baseline.
- A title has no letter or digit, as one in Japanese alone.

A name is one path segment of letters, digits, `.`, `_` or `-`.
In a `test.concurrent`, name each baseline: after its first await,
bun:test reports no running test, so an unnamed call there throws as one
outside a test does.

Baselines are written whole: to a temporary name beside the file,
then renamed into place.
Commit `__plautus__/`, and ignore the artifacts:

```gitignore
.plautus/
```

The test file is `Bun.main`, the file `bun test` is running.
The options `testFile`, `update`, and `missing: "write" | "fail"`
override it and the environment, per call.

## Related

- [Image comparison](images.md)
- [Layout checks](layout.md)
- [Accessibility checks](a11y.md)
