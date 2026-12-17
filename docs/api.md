# API

plautus's API is the two matchers on `plautus/test`'s `expect`,
`toHold` for design rules and `toMatchBaseline` for drift,
the functions behind them for code outside `expect`,
and four entries for what fewer suites need.

```ts
// tests/home.spec.ts
import { audit, configure, expect, settle, sweep, test } from "plautus/test";

configure({ tooltipTriggers: "[data-tooltip]" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await settle(page);
});

test("holds the design rules", async ({ page }) => {
  await expect(page).toHold(["fits", "clickable", "target", "contrast"]);
  await expect(page.locator("nav a")).toHold("aligned", { edge: "baseline" });
});

// Baselines named after their tests:
// __plautus__/home.spec.ts/looks-as-it-did-when-accepted.*
test("looks as it did when accepted", async ({ page }) => {
  await expect(page).toMatchBaseline();
});

test("reflows at every width and setting", async ({ page }) => {
  await sweep(page, { variants: [1280, 320, "1280 forced"] });
});

test("an agent reads the findings as data", async ({ page }) => {
  const findings = await audit(page, ["overflow", "contrast"]);
  for (const f of findings) console.log(f.rule, f.path, f.message);
});
```

Every name below is in the package's `.d.ts` with the same JSDoc,
so an editor's hover, and an agent reading types,
sees what this page says.

## Which to use

| You want to | Use | Where |
| --- | --- | --- |
| write a test file with every matcher and function in one import | `import { expect, test, watch } from "plautus/test"` ([`plautus/test`](#plautustest)) | a test |
| add the matchers to an `expect` of your own | `base.extend(matchers)`, with `perfMatchers` and `orderMatchers` for theirs | a test |
| hold a page to the design rules | `await expect(page).toHold(["fits", "clickable"])` | a test |
| hold some elements to a rule | `await expect(page.locator("nav a")).toHold("aligned", { edge: "baseline" })` | a test |
| check contrast or run axe | `toHold("contrast")`, `toHold("axe", { tags: ["wcag2aa"] })` | a test |
| keep content from jumping as the page loads, or after an action | `await expect(page).toHold("shift")`, again after the action | a test, in Chromium |
| hold an overlay's round trip: focus moves in and stays, the page behind is out of reach, Escape closes it, focus comes back | `await expect(page.getByRole("button", { name: "Delete" })).toHold("dialog", { scrollLock: true })` | a test |
| show a person the page is busy while a request is slow | `sweep(page, { rules: ["feedback"], variants: ["slow"], open })`, or `await watch(page)` before the first `goto`, then `toHold("feedback")` | a test |
| catch any change to pixels, layout or the aria tree since the last accepted run | `await expect(page).toMatchBaseline()`, named after the test ([names](baselines.md#names)) | a test |
| catch layout drift without holding pixels, which font rendering shifts | `toMatchBaseline({ layout: true })` | a test |
| hold a second state in one test, or a baseline outside a test | `toMatchBaseline("saved")`, `sweep(page, { name: "saved", variants })` | a test, a script |
| hold the rules across widths, forced colors, dark, RTL, zoom, long text, CJK, emoji and mixed-direction text, fallback fonts, scrollbars, print, touch, and a slow, offline or failing network | `sweep(page, { variants: [1280, 320, "1280 forced"] })` | a test |
| hold one page under every combination of its query params, as a component's props | `sweep(page, { variants, cases: { kind: ["primary", "secondary"], size: ["sm", "lg"] } })` ([Sweeps](rules.md#sweeps)) | a test |
| read every finding as data | `audit(page, rules)` | a script, an agent, a report |
| fail outside `expect` | `hold(page, rules)` | a script, a setup hook |
| set what every rule reads once | `configure({ hidden, tooltips, unstableIds })` | a suite's setup |
| wait until a page or a scroller stops moving | `settle(page)`, `settle(locator)` | before a shot or a rule |
| make every run draw the same frame | `freeze(page, { theme: "dark" })` before the first `goto` | a baseline suite |
| hold one pixel or one color's share | `(await pixels(locator)).at(0, 0)`, `.count(color)` | a test |
| compare two PNGs in hand | `compareImages(a, b)`, or `toMatchBaseline(expectedBytes)` | a script, a test |
| measure one element's contrast, or two colors' | `contrastOf(locator, { property: "border-top-color" })`, `contrastRatio(fg, bg)` | a test |
| hold the aria tree to a template written by hand | `matchesAriaTemplate(await readAriaSnapshot(page), template)` | a test |
| hold scroll frames or input latency to a budget | `toScrollFrames`, `sampleInteractions` with `toLatency` from [`plautus/perf`](#plautusperf) | a perf suite |
| fail a test whose page logged an error, threw, or lost a request | `const run = await watch(page)` before the first `goto`, then `await expect(run).toBeClean()` ([Clean runs](watch.md)) | a test |
| hold what a screen reader is told after an action: a status, an alert, or nothing | `await announcements(page, () => page.click("#save"))` ([Announcements](a11y.md#announcements)) | a test |
| catch an older response rendered over a newer one | `startResponseOrder` with `toRenderLatestResponse` from [`plautus/order`](#plautusorder) | a test |
| catch a double click, a retry or a debounce that sends a save twice | `await expect(page).toSendOnce("/api/save", () => page.dblclick("#save"))` from [`plautus/order`](#plautusorder) ([One send per action](request-order.md#one-send-per-action)) | a test |
| hold a web component to its SwiftUI twin | `toMatchNative` from [`plautus/native`](#plautusnative) | a test on macOS |
| mount many fixtures on one page load | `createTest(fixtureMode())` | a component suite |
| check a page with no test file, its console and requests too | `bunx plautus check <url> --clean --json` ([CLI](cli.md)) | CI, an agent loop |
| tell a usage error from a failed check | `PlautusError`'s `kind` and `code` | a script, a tool |

## Choosing between neighbors

**`toHold`, `hold` or `audit`.**
All three take the same rules and options and measure the same way.
`toHold` fails a test with the principle and the elements;
`hold` throws that message where there is no `expect`;
`audit` returns the findings, and throws only when it is called wrong
or can't measure, so a script can count, filter or rank them,
and an agent can fix them one by one.

**`toHold` or `sweep`.**
`toHold` holds the page as it is, and every finding fails.
`sweep` runs the rules under each variant and holds the findings to a
stored list: a known finding passes, a new one fails,
and a fixed one fails until the list is updated.
Start an existing app on `sweep`, and move a page to `toHold` once its
list is empty.

**`toHold` or `toMatchBaseline`.**
A rule is right or wrong from the first run, with nothing stored.
A baseline only says the page changed since someone accepted it,
an improvement included.
Rules catch what is wrong; baselines catch what moved.

**`settle` or `freeze`.**
`settle` waits for the page you have: fonts, images, animations,
a virtual list's scroll.
`freeze` takes away what differs between runs: the clock, `Math.random`,
the theme, other origins and their fonts.
Every shot wants `settle`; a pixel baseline shared across runs
and machines wants `freeze` too.

**`pixels` or a pixel baseline.**
`pixels` holds one fact with no file: the ring is drawn,
the swatch is `rgb(15, 98, 254)`.
A baseline holds every pixel, and fails on any change.

**The `contrast` rule or `contrastOf`.**
The rule holds every piece of text in scope to WCAG's ratio for
its size.
`contrastOf` measures one element's property,
a border or an icon's fill, against what shows behind it,
for a threshold you choose.

**A test or `plautus check`.**
`plautus check` runs the page-wide rules on URLs with no test file,
as a CI gate or an agent's loop.
Tests reach what it can't: one component's elements,
a state you click into, a baseline.

<!-- Generated below from each entry's exports and their JSDoc: edit the JSDoc, then run the generator. -->

## `plautus`

What a test writes: the matchers, the design rules and their sweep,
settling and freezing a page, its pixels, layout,
contrast and aria tree, and a clean run.

**Matchers**

### `matchers`

```ts
const expect = base.extend(matchers);
```

Every web matcher, for `expect.extend(matchers)`:
`toHold` for the design rules, `toMatchBaseline` for baselines,
and `toBeClean` for a run `watch` recorded.
Perf and request order matchers come from `plautus/perf`
and `plautus/order`.
`plautus/native` has the native twin's.

### `toMatchBaseline()`

```ts
await expect(received).toMatchBaseline(
  nameOrOptions?: string | Uint8Array | BaselineMatchOptions,
  maybeOptions?: BaselineMatchOptions,
)
```

Holds a page to the baselines stored under one name:
its pixels, its aria tree, and the layout of its `data-plautus` nodes
when it has some or a layout baseline exists.
A page that breaks two fails once, naming both.
A locator or PNG bytes hold pixels alone, a layout snapshot its layout,
an aria snapshot string its tree; PNG bytes as `name` compare inline,
with no file.
The first run writes each baseline and passes; with `CI` set,
a missing one fails.

Without a name, the running test names it:
its describe titles and its own, lowercase,
each run of other characters a `-`, so `describe("checkout")` with
`test("pays")` holds `checkout-pays`.
A second unnamed call in one test, a test sharing its title with an
earlier one in the file, and a call outside a test each throw before
reading the page, asking for a name.
Name the second state a test holds, and any baseline a helper
or loop holds.

```ts
await expect(page).toMatchBaseline();
await expect(page).toMatchBaseline({ pixels: false });
await expect(page).toMatchBaseline("saved");
```

### `toHold()`

```ts
await expect(received).toHold(...args: RuleArgs)
```

Holds a page, a locator, or locators to one rule or several,
and fails naming each broken rule's principle,
each offending element by a short CSS path, and what was measured.
Options passed with a rule win over `configure`'s.

```ts
await expect(page).toHold(["fits", "clickable", "target"]);
const links = page.locator("nav a");
await expect(links).toHold("aligned", { edge: "baseline" });
```

### `toBeClean()`

```ts
await expect(received).toBeClean()
```

Holds a `watch(page)` handle to a clean run:
it fails when the page logged a console error,
threw or rejected with nothing to catch it, lost a request,
or got a 400 or above for its document or a subresource,
one line each with its kind, text and where it came from.
It reads what was recorded when it runs, after what `ignore` left out.

```ts
const run = await watch(page, { ignore: [/favicon/] });
await page.goto("/");
await expect(run).toBeClean();
```

**Functions**

### `announcements()`

```ts
function announcements(
  page: SettlePage,
  action: () => unknown,
  options?: AnnouncementsOptions,
): Promise<readonly Announcement[]>
```

Records what the page's live regions announce while `action` runs,
in order: changes to an `aria-live` region, a `role` of `status`,
`alert` or `log`, or an `<output>`.
An atomic region (`aria-atomic`, or an alert or status) says its whole
text, any other the text a change added;
a region `aria-busy` holds says it once busy clears,
and a hidden one says nothing.
A region inserted already holding its text is left out
unless it is an alert, since screen readers mostly miss it.
After the action, it waits for the page to settle and two quiet frames,
each wait capped at `timeoutMs`.

```ts
const said = await announcements(page, () => page.click("#save"));
expect(said).toEqual([
  { text: "Saved", politeness: "polite", path: "p#status", inserted: false },
]);
```

### `audit()`

```ts
function audit(scope: RuleScope, ...args: RuleArgs): Promise<RuleFinding[]>
```

Runs rules on a scope and returns every finding instead of failing,
so a sweep, a script or an agent reads them all at once.
Takes what `toHold` takes; a scope with nothing to check returns none.
Resting rules share one walk of the page.

```ts
const findings = await audit(page, ["fits", "overflow", "clickable"]);
```

### `compareImages()`

```ts
function compareImages(
  actualPng: Uint8Array,
  expectedPng: Uint8Array,
  options?: ImageMatchOptions,
): ImageDiffReport
```

Compares two PNGs pixel by pixel, as the side-by-side check does:
both composite over an opaque background,
a pixel differs when its largest channel difference passes the
tolerance, and the share is over compared pixels alone.
Masked and trimmed pixels leave the share and the mean.
Images of different sizes fail unless `sizes` is `"overlap"`.
Byte-equal PNGs pass at 0% without decoding, and write no diff sheet.

### `compareLayoutSnapshots()`

```ts
function compareLayoutSnapshots(
  actual: LayoutSnapshot,
  expected: LayoutSnapshot,
  options?: LayoutCompareOptions,
): LayoutHashReport
```

Compares two snapshots node by node:
each rect within `tolerancePx` (default 0.5 CSS px),
each curated style exactly, and a node on one side only fails.
The hashes are reported too, but the per-node compare is the verdict,
so subpixel rounding passes while a token drift names the node,
the property, and both values.

### `configure()`

```ts
function configure(defaults: RuleDefaults): void
```

Sets what every rule reads for the rest of the process,
over the built-in defaults: call it once in a suite's setup.
A call replaces the last one, and options passed with a rule win
over both.

### `contrastOf()`

```ts
function contrastOf(
  locator: ContrastLocator,
  options?: ContrastOfOptions,
): Promise<number | undefined>
```

The WCAG 2 contrast of one element's color against the backdrop a viewer
sees behind it, at full precision: `property` (default `color`) of the
element, or of its `pseudo`-element,
composited over every background up to the first opaque one,
each box's opacity applied, then the white canvas.
Undefined when a background image shows behind it,
or the paint is a gradient.

### `contrastRatio()`

```ts
function contrastRatio(fg: string, bg: string): number | undefined
```

WCAG 2 contrast for two color strings.
A translucent foreground composites over the background;
a translucent background gives undefined.

### `fixtureMode()`

```ts
function fixtureMode(options?: FixtureModeOptions): Mode
```

Returns a mode for `createTest` that runs the file's tests on one host
page, mounting the fixture `goto` names:
`/card.html?x=1` mounts `card` with `?x=1`,
so one page load serves every test.

### `freeze()`

```ts
function freeze(page: FreezePage, options?: FreezeOptions): Promise<void>
```

Installs the whole freeze before the first goto: media and theme,
viewport, seeded random and hidden caret, the clock,
and the network allowlist with any mapped fonts.
Call it before navigating so the first document already meets all of it.

### `hashLayoutSnapshot()`

```ts
function hashLayoutSnapshot(
  snapshot: LayoutSnapshot,
  options?: LayoutHashOptions,
): string
```

Hashes a snapshot's rects and curated styles with SHA-256 hex.
Nodes are sorted by id and the rect is rounded,
so the hash is stable across runs and catches token drift in spacing
or color without decoding any PNG.

### `hold()`

```ts
function hold(scope: RuleScope, ...args: RuleArgs): Promise<void>
```

Holds a scope to rules and throws when one breaks,
with the message `toHold` prints, for a script
or an agent outside `expect`.
Takes what `toHold` takes.

```ts
await hold(page.locator(".toolbar"), "aligned", { edge: "top" });
```

### `matchesAriaTemplate()`

```ts
function matchesAriaTemplate(actual: string, template: string): boolean
```

Whether an aria snapshot matches a template in Playwright's YAML:
a quoted name or a regular expression,
with `[attr]` filters and nested children by indent,
so a template written by hand can leave out what it doesn't hold.

### `pixels()`

```ts
function pixels(
  source: PixelsTarget | Uint8Array | DecodedImage,
): Promise<Pixels>
```

Reads an image's pixels: a locator or page is screenshotted,
PNG bytes are read as they are, and a decoded image is wrapped.
Colors go in and come out as CSS strings,
as `getComputedStyle` writes them, so a pixel compares with a style the
test read.

```ts
const search = await pixels(page.locator(".search"));
search.at(0, 0); // "rgb(255, 255, 255)"
search.count(focusColor, { tolerance: 2 }).count; // 0: no ring inside
```

### `readAriaSnapshot()`

```ts
function readAriaSnapshot(page: A11yPage): Promise<string>
```

Reads the page's aria snapshot.
When the page offers `ariaSnapshot` it is used;
otherwise the page engine's snapshot is evaluated.

### `readLayout()`

```ts
function readLayout(
  page: LayoutPage,
  options?: LayoutHashOptions,
): Promise<LayoutReadback>
```

Reads every `[data-plautus]` node's rect and curated styles in one
evaluate, then hashes them.
`measuredMs` is the wall time from the evaluate to the hash,
printed by callers so the cost is measured, not guessed.

### `readLens()`

```ts
function readLens(page: SettlePage, options?: LensOptions): Promise<LensReadback>
```

Reads back the canvas the page drew
(`#lens` unless `selector` says otherwise) as PNG bytes, raw RGBA,
and the hash that repeats when the freeze holds.
It never draws on the canvas, so the hash is the page's own drawing;
it finishes animations and settles first.

### `settle()`

```ts
function settle(
  target: SettleTargetPage | SettleLocator,
  options?: SettleOptions,
): Promise<void>
```

Waits until `target` holds still.
A page waits on its fonts, images in view,
finite animations and a frame, and with `timers`,
on the timeouts the page set since `watch(page)`.
A locator waits until its scroll offsets,
scroll size and contents read the same for two frames,
as a virtual list does once it has rendered what a scroll brought in;
it reads only `timeoutMs`.
Each wait caps at `timeoutMs` (default 1,000).

### `sweep()`

```ts
function sweep<P extends SweepPage, const C extends SweepCases = SweepCases>(
  page: P,
  options: SweepOptions<P, C>,
): Promise<SweepReport>
```

Runs the design rules on a page under each variant,
for each case of `cases` when it has them,
and holds the findings to the baseline named `name`,
or after the running test, beside the test file.
The first run writes it (outside `CI`);
after that a finding it doesn't list fails,
and so does a listed one the page doesn't produce.
`PLAUTUS_UPDATE=1` rewrites only the entries that moved,
keeping the rest as they were.
Resolves with the findings when it holds;
rejects with a message naming each finding and its principle.

### `trackTimers()`

```ts
function trackTimers(
  page: TrackTimersPage,
  options?: TrackTimersOptions,
): Promise<void>
```

Tracks the page's pending timeouts, in this document
and every one after it, so `settle(page, { timers: true })` can wait
them out.
A timeout set before it isn't seen.
Timeouts of 0 ms and those over `maxDelayMs` (default 1,000) aren't
tracked, and neither are statius's clock's:
they fire only when the test runs the clock.

Deprecated.
Call `watch(page)` before the first `goto`; it tracks timeouts too.

### `watch()`

```ts
function watch(page: WatchPage, options?: WatchOptions): Promise<Watch>
```

Records what the page reports going wrong, from the call until `stop()`:
console errors (and warnings, with `warnings: true`),
exceptions and promise rejections nothing caught,
requests that got no response, and the page's document
or a subresource answered 400 or above.
Hold the run with `toBeClean`; an event `ignore` matches is left out.
It also tracks the page's timeouts and fetch and XMLHttpRequest calls,
in this document and every one after it,
for `settle(page, { timers: true })`,
the `feedback` rule and `announcements`.
Await it before the first `goto`, and before `freeze`,
so request times come from the real clock.

```ts
const run = await watch(page, { ignore: [/favicon/] });
await page.goto("/");
await expect(run).toBeClean();
```

**Constants**

### `RULES`

```ts
const RULES: Readonly<Record<RuleName, RulePrinciple>>
```

Every rule by its name, the one `toHold`, a sweep,
the CLI and a finding use, with the principle,
source and cost a failure ends with.

**Classes**

### `PlautusError`

```ts
class PlautusError extends Error {
  readonly code: PlautusErrorCode;
  readonly kind: PlautusErrorKind;
  constructor(
    code: PlautusErrorCode,
    message: string,
    options?: ErrorOptions,
  );
}
```

An error plautus names: its `code` says which failure,
its `kind` what to do.
The CLI reports any other error as `PL_INTERNAL`.

**Options**

### `AlignedOptions`

Options for the `aligned` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `edge` | `RuleEdge` | The edge the elements share. |
| `ink?` | `boolean` | `true` measures the text and icons, `false` the border box. Default: the text of an element with its own text on an inline edge, else the box. |

### `AnnouncementsOptions`

Options for `announcements`.

| Field | Type | What it is |
| --- | --- | --- |
| `timeoutMs?` | `number` | How long in ms each wait after the action lasts: settling, then the quiet that ends the recording. Default 1,000. |
| `inserted?` | `boolean` | Also return what a region inserted already holding its text said, which screen readers mostly miss, marked `inserted`. Default false. |

### `AxeOptions`

Options for the `axe` rule: the sweep's, and the defaults.

Plus every field of [`RuleDefaults`](#ruledefaults)
and [`AxeSweepOptions`](#axesweepoptions).

### `AxeSweepOptions`

What an axe run checks, in `AxeBuilder`'s terms.

| Field | Type | What it is |
| --- | --- | --- |
| `tags?` | `readonly string[]` | Run only rules with these tags, such as `wcag2aa`. |
| `runOnly?` | `readonly string[]` | Run only these rule ids. |
| `include?` | `string \| readonly string[]` | Sweep only under these selectors, as `AxeBuilder.include`. |
| `exclude?` | `string \| readonly string[]` | Leave out what is under these selectors, as `AxeBuilder.exclude`. |
| `disableRules?` | `readonly string[]` | Skip these rule ids, as `AxeBuilder.disableRules`. |
| `allowMissing?` | `boolean` | Pass, marked `missing`, when the project has no axe-core. Off by default, so a sweep that can't run fails. |

### `BaselineMatchOptions`

Which of a page's baselines `toMatchBaseline` holds, where they live,
and how the pixels and the layout compare.
A page holds its pixels and aria tree,
and the layout of its `data-plautus` nodes when it has some
or a layout baseline exists.
`false` leaves one out; naming any `true` holds only those named,
so `{ layout: true }` holds the layout alone.
PNG bytes and a locator hold pixels alone.

Plus every field of [`BaselineOptions`](#baselineoptions),
[`ImageMatchOptions`](#imagematchoptions) and
[`LayoutCompareOptions`](#layoutcompareoptions).

| Field | Type | What it is |
| --- | --- | --- |
| `pixels?` | `boolean` | Hold the pixels, `<name>.<variant>.png`. |
| `layout?` | `boolean` | Hold the `data-plautus` nodes' layout, `<name>.<variant>.layout.json`. |
| `aria?` | `boolean` | Hold the aria tree, `<name>.aria.yml`. |

### `BaselineOptions`

Where a named baseline lives and when it is written.

| Field | Type | What it is |
| --- | --- | --- |
| `testFile?` | `string` | The test file the baseline sits beside. Default: the running test's file, as `bun test` reports it, else `Bun.main`. |
| `update?` | `boolean` | Rewrite the baseline from the received value and pass. Default: `PLAUTUS_UPDATE=1` in the environment. |
| `missing?` | `"write" \| "fail"` | A missing baseline is written and passes (`"write"`), or fails naming its path (`"fail"`). Default `"fail"` when `CI` is set, else `"write"`, so CI never passes on an expectation it just made. |
| `variant?` | `string` | What the baseline's file name is kept apart by, as `home.chromium-darwin.png`. Default: the browser (`STATIUS_BROWSER`, else `chromium`) and `process.platform` for an image or a layout, the browser alone for a sweep, none for an aria template. `""` shares one baseline everywhere. |

### `CleanConfig`

What `check --clean` leaves out, as `watch` takes it.

| Field | Type | What it is |
| --- | --- | --- |
| `ignore?` | `readonly (string \| RegExp)[]` | Problems the run may report: a string is found in a problem's text or URL, a RegExp tested against each. |

### `ContrastOfOptions`

Options for `contrastOf`.

| Field | Type | What it is |
| --- | --- | --- |
| `property?` | `string` | The color property to read, such as `fill`, `stroke`, `border-top-color`, or `background-color`. Default `color`, which is held to the text ratio for its size; any other property to the non-text ratio, 3:1. |
| `pseudo?` | `string` | A pseudo-element to read the property from, such as `::before`. |

### `ContrastOptions`

Options for the `contrast` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `minRatio?` | `number` | The ratio all text must reach. Default WCAG AA: 4.5, or 3 for large text (24px, or 18.66px bold). |

### `DialogOptions`

Options for the `dialog` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `close?` | `string` | How the dialog closes: `"Escape"`, pressed with focus inside it, or a selector for the control to click, as `.bx--modal-close`, looked for inside the dialog first. Default `"Escape"`. |
| `scrollLock?` | `boolean` | Whether the page behind must not scroll while the dialog is open, tried with a wheel over the page outside it. Default `false`. |
| `timeoutMs?` | `number` | How long, in ms, each wait lasts: for the dialog to show, for focus to move into it, for it to close, and for focus to come back. Default 1,000. |

### `FeedbackOptions`

Options for the `feedback` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `within?` | `number` | How soon, in ms, the page must show it is busy once a request starts; a request that ends sooner needs nothing shown. Default 100, the limit for a response to feel instant. |
| `include?` | `string \| readonly string[]` | The requests to hold, as a URL glob or several, as `/api/*`; one that starts with `/` matches the path on any origin. Default every fetch and XMLHttpRequest. |

### `FixtureModeOptions`

Options for `fixtureMode`.

| Field | Type | What it is |
| --- | --- | --- |
| `page?` | `string` | The host page's path under the base URL. Default `/host.html`. |
| `fixture?` | `(url: string) => HostFixture \| null` | The fixture a `goto` URL names, or null to load the URL as a page. Default: `/<name>.html` and its query string. |

### `FreezeOptions`

Options for `freeze`.

| Field | Type | What it is |
| --- | --- | --- |
| `theme?` | `"light" \| "dark"` | Color scheme to emulate. Default `"light"`. |
| `time?` | `number \| string \| Date` | The instant the clock is installed at. Default 2025-01-01T00:00:00Z. |
| `seed?` | `number` | Seed for the page's `Math.random`. Default 1. |
| `fonts?` | `readonly FreezeFont[]` | Font requests answered from local files, matched first. |
| `baseURL?` | `string` | The page's origin. Default: the origin of the first request, which is the document the first `goto` opens. |
| `allow?` | `readonly string[]` | More origins whose requests go through. |
| `external?` | `"abort" \| "empty"` | What a request to any other origin gets: `"abort"` fails it, `"empty"` answers 204 with no body. Default `"abort"`. |
| `routes?` | `Readonly<Record<string, FreezeStub>>` | Extra route stubs, matched before the rest. |

### `HoldStillOptions`

Options for the `still` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `ms?` | `number` | How long the page must hold still, in ms. Default 300. |

### `ImageMatchOptions`

Options for comparing two images.

| Field | Type | What it is |
| --- | --- | --- |
| `tolerance?` | `number` | Per-channel threshold; above it a pixel differs. Default 40. |
| `mask?` | `readonly MaskRect[]` | Rectangles excluded from the share and the mean. |
| `trim?` | `number` | Border pixels excluded on every side. Default 0. |
| `maxDiffsPercent?` | `number` | Differing share percent no larger than this still passes. Default 3 against an expected image, 0 against a named baseline. |
| `diffPath?` | `string` | When set, write the side-by-side diff sheet here. |
| `sizes?` | `"match" \| "overlap"` | `"match"` (the default) fails images of different sizes, so a truncated or overflowing render can't pass on its overlap. `"overlap"` compares the top-left overlap alone. |
| `background?` | `readonly [number, number, number]` | Opaque RGB both images composite over before comparing, so a transparent pixel compares as the color a screen shows behind it. Default white. |

### `LayoutCompareOptions`

Options for comparing a layout against a snapshot.

Plus every field of [`LayoutHashOptions`](#layouthashoptions).

| Field | Type | What it is |
| --- | --- | --- |
| `tolerancePx?` | `number` | How far a rect may move, in CSS px, and pass. Default 0.5. Styles always compare exactly, and a hash compares exactly whatever this says. |

### `LayoutHashOptions`

Options for hashing and reading a layout.

| Field | Type | What it is |
| --- | --- | --- |
| `properties?` | `readonly string[]` | Style properties to hash. Default curated set. |
| `roundTo?` | `number` | Fractional digits for the rect. Default 2. |

### `LensOptions`

Options for `readLens`.

| Field | Type | What it is |
| --- | --- | --- |
| `settle?` | `boolean` | Finish animations and settle before reading. Default true. |
| `selector?` | `string` | The canvas to read. Default `"#lens"`. |

### `PageOverflowOptions`

Options for the `overflow` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `vertical?` | `boolean` | A page taller than the window fails too. Default `false`. |

### `PitchOptions`

Options for the `pitch` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `grid?` | `number` | The grid the pitch is a multiple of, in CSS px. Default 4. |
| `skip?` | `string` | Rows to leave out, such as a group header. |

### `PixelCountOptions`

Options for `Pixels.count`.

| Field | Type | What it is |
| --- | --- | --- |
| `tolerance?` | `number` | The most each of red, green, and blue may differ from a color and still count as it. Default 0, exact. |
| `band?` | `number` | Count only the pixels this many from the image's edge, such as a 4 px focus ring. Default all of them. |

### `PlautusConfig`

The config file's shape, as a user writes it.

| Field | Type | What it is |
| --- | --- | --- |
| `url?` | `string` | One page, when `urls` is more than one needs. |
| `urls?` | `readonly string[]` | The pages to check, each resolved against `baseUrl`. |
| `urlsFile?` | `string` | A file of pages to check, one per line, beside the config. |
| `baseUrl?` | `string` | Where relative URLs resolve, as `http://localhost:5173`. |
| `browser?` | `"chromium" \| "webkit"` | The browser to launch. Default `chromium`. |
| `baseline?` | `string` | Baseline name `check` holds findings to. Default none. |
| `budget?` | `number` | Findings `check` tolerates before it fails. Default 0. |
| `cls?` | `number` | Layout shift on mount `check` tolerates before it fails, scored as the `shift` rule scores it. |
| `clean?` | `boolean \| CleanConfig` | Also fail on what the page reports going wrong as it loads and settles: a console error, an uncaught exception or rejection, the page or a subresource answered 400 or above, a request that got no answer. `{ ignore }` leaves some out. `--clean` turns it on. Default off. |
| `report?` | `string` | An HTML experience page `check` writes for the run. |
| `rules?` | `readonly RuleConfig[]` | The rules to run, replacing the page-wide defaults. A rule a `--rule` flag names joins them on the page when it isn't there. |
| `sweeps?` | `readonly string[]` | Sweep tokens to also check each page under, one variant per token: a width in px, `pseudo`, `zoom`, `spacing`, `forced`, `dark`, `light`, `rtl`, `ltr` or `calm`. |
| `cases?` | `SweepCases` | Query params to check each page under, every combination of their values, each one a page of its own: `{ kind: ["primary", "secondary"], size: ["sm", "lg"] }` checks `?kind=primary&size=sm` and 3 more, beside the params a URL has. At most 256. |
| `presets?` | `Readonly<Record<string, PresetConfig>>` | Named field sets `--preset` applies over the fields above. |

### `PresetConfig`

One named set of config fields a preset applies over the base.

| Field | Type | What it is |
| --- | --- | --- |
| `url?` | `string` | One page, when `urls` is more than one needs. |
| `urls?` | `readonly string[]` | The pages to check, each resolved against `baseUrl`. |
| `urlsFile?` | `string` | A file of pages to check, one per line, beside the config. |
| `baseUrl?` | `string` | Where relative URLs resolve, as `http://localhost:5173`. |
| `browser?` | `"chromium" \| "webkit"` | The browser to launch. Default `chromium`. |
| `baseline?` | `string` | Baseline name `check` holds findings to. Default none. |
| `budget?` | `number` | Findings `check` tolerates before it fails. Default 0. |
| `cls?` | `number` | Layout shift on mount `check` tolerates before it fails, scored as the `shift` rule scores it. |
| `clean?` | `boolean \| CleanConfig` | Also fail on what the page reports going wrong as it loads and settles: a console error, an uncaught exception or rejection, the page or a subresource answered 400 or above, a request that got no answer. `{ ignore }` leaves some out. `--clean` turns it on. Default off. |
| `report?` | `string` | An HTML experience page `check` writes for the run. |
| `rules?` | `readonly RuleConfig[]` | The rules to run, replacing the page-wide defaults. |
| `sweeps?` | `readonly string[]` | Sweep tokens to also check each page under. |
| `cases?` | `SweepCases` | Query params to check each page under, every combination. |

### `ProximityOptions`

Options for the `proximity` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `items?` | `string` | The items in each group. Default its children. |
| `ratio?` | `number` | How many times wider the gap between groups must be than the widest gap inside either. Default 2. |

### `ReadableOptions`

Options for the `readable` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `minPx?` | `number` | The smallest text, in CSS px. Default 12. |
| `maxLineChars?` | `number` | The longest line of prose, in characters; 0 is off. Default 80. |

### `RuleDefaults`

What every rule reads, settable once per suite with `configure`.

| Field | Type | What it is |
| --- | --- | --- |
| `hidden?` | `readonly string[]` | Content hidden on purpose, which no rule checks: screen reader text, a closed tooltip. Anything under `clip` or `clip-path` is skipped too. Default `[hidden]`, `.sr-only`, `.visually-hidden`. |
| `tolerance?` | `number` | How far, in CSS px, a measure may miss and pass. Default 0.5. |
| `unstableIds?` | `RegExp \| null` | Ids a framework generates on each mount, which a finding's path steps past so it stays put across runs. Default React's `useId` shapes; `null` trusts every id. |
| `unstableClasses?` | `RegExp \| null` | Hashed class names a path leaves out. Default `svelte-` classes. |
| `tooltips?` | `string` | Tooltips that can hold the full text of cut-off text once it is hovered. Default `[role="tooltip"]`. |
| `tooltipTriggers?` | `string` | Elements that open a tooltip with their text on hover or focus, so cut-off text inside one has its full value. Default none. |
| `hoverTimeoutMs?` | `number` | How long a hover waits for the full text, in ms. Default 1,500. |
| `hoverBudgetMs?` | `number` | Total time one batch of hover probes may spend, in ms. Default 10,000. |

### `SettleOptions`

Options for `settle`.

| Field | Type | What it is |
| --- | --- | --- |
| `timeoutMs?` | `number` | Per wait cap for fonts, images, animations, and timers. Default 1,000. |
| `timers?` | `boolean` | Also wait until no timeout of up to 1,000 ms the page set since `watch(page)` is pending, and the animations they start have ended. Throws without `watch`. Default false. |
| `finish?` | `boolean` | First finish every finite CSS and Web animation and pause every infinite one at time 0, so a shot meets one fixed frame. Default false. |

### `ShiftOptions`

Options for the `shift` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `maxShift?` | `number` | The most layout shift the largest session window may score, as Core Web Vitals counts it. Default 0.1, its "good" threshold. |

### `SingleRingOptions`

Options for the `ring` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `skip?` | `string` | Child components whose rings the scope doesn't own. |

### `SpacingOptions`

Options for the `spacing` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `scale?` | `readonly number[]` | The steps padding, margin and gap may take, in CSS px. Default 0, 2, 4, 8, 12, 16, 24, 32, 40, 48, 64, 80, 96. |

### `StatesOptions`

Options for the `states` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `states?` | `readonly RuleState[]` | The states to force, one at a time. Default hover, focus, active. |

### `StrayScrollOptions`

Options for the `scroll` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `maxPx?` | `number` | The most a stray scroll moves, in CSS px. Default 4. |

### `SweepOptions`

Options for `sweep`, whose hooks get the page it was given.

Plus every field of [`BaselineOptions`](#baselineoptions)
and [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `name?` | `string` | The baseline's name, one per page: `checkout`. Default: the running test's describe titles and its own, lowercase, each run of other characters a `-`, as `checkout-pays`. Outside a test, or for a second unnamed sweep in one test, the sweep throws before it starts, asking for one. |
| `rules?` | `readonly (RuleName \| SweepRule)[]` | Default `overflow`, `borders`, `fits`, `ring`, `clickable`, `target`, `readable`, `scroll`, `images` and `motion`. |
| `variants?` | `readonly (SweepSetting \| SweepVariant)[]` | The variants, in order: `[320, "1280 forced", "dark rtl"]`. A setting alone is a variant of one axis; `{ axes, name, rules }` names one or picks its rules. Default one variant: the page as it is, `"default"`. |
| `cases?` | `C` | Query params to check the page under, every combination of their values, each case under every variant: `{ kind: ["primary", "secondary"], size: ["sm", "lg"] }` is 4 cases, the first `kind=primary,size=sm`, the last `kind=secondary,size=lg`. `open` gets each case; without `open`, each case's params are set on the page's URL, beside the ones it has, and the page loaded. Each finding is named by its case first, so one baseline holds them all. At most 256 cases. Default none: the page as it is. |
| `open?` | `(page: P, params: SweepCase<C>) => Promise<unknown>` | Loads the page again after a variant's `before-open` axes, so a component that measures itself on mount sees the variant; with `cases`, it gets the case to open, as `{ kind: "primary", size: "sm" }`. Default none: the page stays loaded and is only resized and restyled, and each case is opened at its URL. |
| `settle?` | `(page: P) => Promise<unknown>` | Waits the page out before the rules run. Default: finish finite animations, stop infinite ones at their start, then wait the fonts and two frames. |
| `ignore?` | `readonly SweepIgnore[]` | Findings to leave out, each with its reason. |

### `TabOptions`

Options for the `focus` and `order` rules.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `max?` | `number` | The most focus stops to Tab through. Default every one. |

### `TabularOptions`

Options for the `tabular` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `include?` | `string \| readonly string[]` | More elements whose numbers line up or change in place, as a selector or several, beside the table cells whose text is a number, timers, `<output>` and number statuses it holds already. |

### `TargetSizeOptions`

Options for the `target` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `min?` | `number` | The least width and height, in CSS px. Default 24. |

### `TokensOptions`

Options for the `tokens` rule; a kind left out isn't checked.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `colors?` | `readonly string[]` | The colors allowed, as any CSS color. |
| `fontSizes?` | `readonly (number \| string)[]` | The font sizes allowed: px, or a CSS length such as `1rem`. |
| `lineHeights?` | `readonly (number \| string)[]` | The line heights allowed: a ratio such as 1.5, or a CSS length. |
| `fontWeights?` | `readonly number[]` | The font weights allowed. |
| `fromRoot?` | `boolean` | The root's custom properties are tokens too: each color a color, each length a size or line height, each number a weight or ratio. Default `false`. |

### `TouchOptions`

Options for the `touch` rule.

Plus every field of [`RuleDefaults`](#ruledefaults).

| Field | Type | What it is |
| --- | --- | --- |
| `max?` | `number` | The most hidden controls to probe with a forced hover. Default every one. |

### `TrackTimersOptions`

Options for `trackTimers`.

| Field | Type | What it is |
| --- | --- | --- |
| `maxDelayMs?` | `number` | The longest timeout tracked, in milliseconds; a longer one is a cache or a poll, not a delay to wait out. Default 1,000, the settle cap. |

### `WatchOptions`

Options for `watch`.

| Field | Type | What it is |
| --- | --- | --- |
| `ignore?` | `readonly (string \| RegExp)[]` | What the run may report: a string is found in an event's text or URL, a RegExp tested against each. A match is left out of `events`. |
| `warnings?` | `boolean` | Also record `console.warn`, which is often a library's deprecation notice. Default false. |
| `status?` | `boolean` | Record the page's document or a subresource answered with a status of 400 or above. Default true. |

**Results**

### `Announcement`

One thing a live region said while an `announcements` action ran.

| Field | Type | What it is |
| --- | --- | --- |
| `text` | `string` | What it said, whitespace collapsed: the whole region's visible text when it is atomic, else the text the change added. |
| `politeness` | `"polite" \| "assertive"` | `assertive` interrupts the reader, `polite` waits for a pause: `aria-live`'s value, else `assertive` for `role="alert"` and `polite` for `status`, `log` and `<output>`. |
| `path` | `string` | The region, as a short CSS path such as `div#toast`. |
| `inserted` | `boolean` | Whether the region was inserted already holding its text. Only an alert is returned so by default, since screen readers announce an inserted alert and mostly miss any other inserted region. |

### `AriaNode`

One aria YAML node.

| Field | Type | What it is |
| --- | --- | --- |
| `role` | `string` | The line's role, such as `button`; empty when it has none. |
| `name` | `string` | The line's accessible name, quotes removed; empty when it has none. |
| `attrs` | `Readonly<Record<string, string \| true>>` | Each `[key=value]` on the line, `true` for a bare `[key]`. |
| `children` | `readonly (AriaNode \| string)[]` | The lines nested under it, a `text:` line as its string. |

### `DecodedImage`

Decoded PNG pixels, row-major RGBA, 8 bits per channel.

| Field | Type | What it is |
| --- | --- | --- |
| `width` | `number` | Width in pixels. |
| `height` | `number` | Height in pixels. |
| `rgba` | `Uint8Array` | Four bytes per pixel, red, green, blue, alpha, rows top down. |

### `FreezeFont`

A font request served from a local file.

| Field | Type | What it is |
| --- | --- | --- |
| `url` | `string \| RegExp` | The request URL: a glob, as `page.route` takes, or a RegExp. |
| `path` | `string` | The file whose bytes answer it; the extension sets the type. |

### `FreezeStub`

A pinned route stub `freeze` fulfills.

| Field | Type | What it is |
| --- | --- | --- |
| `body` | `string \| Uint8Array` | The response body. |
| `contentType?` | `string` | The response's content type. Default `"application/octet-stream"`. |
| `status?` | `number` | The response's HTTP status. Default 200. |

### `ImageDiffReport`

What a pixel comparison found.

| Field | Type | What it is |
| --- | --- | --- |
| `actualWidth` | `number` | The actual image's width in pixels. |
| `actualHeight` | `number` | The actual image's height in pixels. |
| `expectedWidth` | `number` | The expected image's width in pixels. |
| `expectedHeight` | `number` | The expected image's height in pixels. |
| `width` | `number` | Width of the compared top-left overlap, the smaller of the two. |
| `height` | `number` | Height of the compared top-left overlap, the smaller of the two. |
| `pixelsCompared` | `number` | Pixels in the overlap left after `trim` and `mask`. |
| `pixelsDiffering` | `number` | Compared pixels whose largest channel difference passed the tolerance. |
| `pixelsMasked` | `number` | Pixels in the overlap left out by `trim` or `mask`. |
| `sizeMismatch` | `boolean` | Whether the two images differ in width or height. |
| `share` | `number` | Differing pixels as a percent of compared pixels. |
| `mean` | `number` | Mean per-pixel max-channel difference, 0 to 255. |
| `meanNormalized` | `number` | The mean as a fraction, mean divided by 255. |
| `pass` | `boolean` | Whether `share` is at most `maxDiffsPercent` and the sizes match, or `sizes` is `"overlap"`. |
| `diffPath?` | `string` | Where the diff sheet was written; unset when no path was given, or the PNG bytes were equal and passed. |

### `LayoutDifference`

One property of one node that differs past tolerance.

| Field | Type | What it is |
| --- | --- | --- |
| `id` | `string` | The node's `data-plautus` id. |
| `property` | `string` | `rect.x`, `rect.y`, `rect.width`, `rect.height`, a style name, or `node` when one side lacks the node. |
| `expected` | `string` | The expected side's value: CSS px at the hash's rounding for a rect, the computed value for a style, `present` or `absent` for `node`. |
| `received` | `string` | The received side's value, written as `expected` is. |
| `delta?` | `number` | Received minus expected, in CSS px, for a rect. |

### `LayoutHashReport`

What a layout hash comparison found.

| Field | Type | What it is |
| --- | --- | --- |
| `actualHash` | `string` | SHA-256 hex of the actual snapshot. |
| `expectedHash` | `string` | SHA-256 hex of the expected snapshot. |
| `pass` | `boolean` | Whether no property of any node differs past tolerance. |
| `nodeCount` | `number` | Nodes in the actual snapshot. |
| `differingNodes` | `readonly string[]` | Ids of the nodes with any difference, sorted. |
| `differences` | `readonly LayoutDifference[]` | Every differing property, node by node. |
| `tolerancePx` | `number` | The rect tolerance applied: 0 for a hash compare. |
| `measuredMs` | `number` | Wall time in ms to hash and compare the two snapshots. |

### `LayoutNodeSnapshot`

What one `[data-plautus]` node reports for the hash.

| Field | Type | What it is |
| --- | --- | --- |
| `id` | `string` | The node's `data-plautus` attribute value. |
| `rect` | `LayoutRect` | The node's box in page coordinates, in CSS px. |
| `styles` | `Readonly<Record<string, string>>` | Each hashed property's computed value, by property name. |

### `LayoutReadback`

A layout readback: the hash, the nodes, and the time.

| Field | Type | What it is |
| --- | --- | --- |
| `hash` | `string` | SHA-256 hex of the nodes, as `hashLayoutSnapshot` computes it. |
| `nodes` | `readonly LayoutNodeSnapshot[]` | Every `[data-plautus]` node, sorted by id. |
| `measuredMs` | `number` | Wall time in ms from the start of the read to the hash. |

### `LayoutRect`

A rectangle in page coordinates: `getBoundingClientRect` plus the scroll
offset, so scrolling never moves it.

| Field | Type | What it is |
| --- | --- | --- |
| `x` | `number` |  |
| `y` | `number` |  |
| `width` | `number` |  |
| `height` | `number` |  |

### `LayoutSnapshot`

Every node's snapshot for one page.

| Field | Type | What it is |
| --- | --- | --- |
| `nodes` | `readonly LayoutNodeSnapshot[]` | One snapshot per `[data-plautus]` node. |

### `LensReadback`

A lens readback: the bytes the page drew and their hash.

| Field | Type | What it is |
| --- | --- | --- |
| `width` | `number` | The canvas's `width` attribute, in canvas pixels. |
| `height` | `number` | The canvas's `height` attribute, in canvas pixels. |
| `dataUrl` | `string` | The canvas PNG as a data URL. |
| `bytes` | `Uint8Array` | The PNG bytes behind the data URL. |
| `hash` | `string` | SHA-256 hex of the bytes, stable across frozen runs. |
| `renderer` | `string` | WebGL renderer string, deterministic on SwiftShader. |
| `rgba` | `Uint8Array` | The raw RGBA of the canvas, for pixel checks. |

### `MaskRect`

A rectangle to exclude from a comparison, in pixels.

| Field | Type | What it is |
| --- | --- | --- |
| `x` | `number` |  |
| `y` | `number` |  |
| `width` | `number` |  |
| `height` | `number` |  |

### `PixelCount`

What `Pixels.count` found.

| Field | Type | What it is |
| --- | --- | --- |
| `count` | `number` | Pixels that match any of the colors. |
| `share` | `number` | `count` over `total`, 0 to 1. |
| `total` | `number` | Pixels counted: the whole image, or the band. |
| `histogram` | `readonly PixelShare[]` | Every color counted, commonest first. |
| `commonest` | `PixelShare \| undefined` | The commonest color, or undefined for an empty image. |

### `Pixels`

An image's pixels.
`width` and `height` come from the PNG header,
so reading them decodes nothing; `rgba`, `at` and `count` decode once,
on first use.

Plus every field of [`DecodedImage`](#decodedimage).

| Field | Type | What it is |
| --- | --- | --- |
| `at` | `(x: number, y: number) => string` | The color at (`x`, `y`), as `rgb(r, g, b)`, or `rgba(r, g, b, a)` when it isn't opaque. Throws outside the image. |
| `count` | `(colors: string \| readonly string[], options?: PixelCountOptions) => PixelCount` | Counts the pixels that match any of `colors` (CSS color strings), within `tolerance` on each of red, green and blue, with their share and a histogram of every color, commonest first. `band` counts only the pixels that many from the edge. Throws on a color that doesn't parse. |

### `PixelShare`

One color and how much of the counted pixels it covers.

| Field | Type | What it is |
| --- | --- | --- |
| `color` | `string` | `rgb(r, g, b)`, or `rgba(r, g, b, a)` when not opaque. |
| `count` | `number` | Counted pixels of exactly this color. |
| `share` | `number` | `count` over the pixels counted, 0 to 1. |

### `RuleFinding`

One problem a rule found; `kind` and `path` stay put across runs.

| Field | Type | What it is |
| --- | --- | --- |
| `rule` | `RuleName` | The rule that found it. |
| `kind` | `string` | What went wrong, in the rule's words: `out of order`, `faint focus`. |
| `path` | `string` | A short CSS path to the element, or `page`. |
| `message` | `string` | What was measured, naming the element and the numbers. |

### `RulePrinciple`

The principle a rule enforces, which its failure names.

| Field | Type | What it is |
| --- | --- | --- |
| `name` | `string` | The design idea, as a failure names it: `Alignment`. |
| `principle` | `string` | Where the idea comes from, short: `Gestalt continuity`. |
| `source` | `string` | The reference to read. |
| `why` | `string` | What breaking it costs a reader, in a line. |

### `SettleTargetPage`

A page `settle` waits on: it has `goto`, which a locator lacks.

Plus every field of [`SettlePage`](#settlepage).

| Field | Type | What it is |
| --- | --- | --- |
| `goto` | `(url: string) => Promise<unknown>` |  |

### `SweepAxis`

One setting on one axis a sweep varies: the width 320, forced colors,
the dark scheme, right to left.

| Field | Type | What it is |
| --- | --- | --- |
| `axis` | `string` | The axis, which a variant sets once: `width`, `forced-colors`. |
| `name` | `string` | This setting, as the variant's name carries it: `320`, `forced`. |
| `rules` | `readonly RuleName[]` | The rules a change on this axis can change. A variant reruns a rule only when it sets one of the axes the rule lists differently from every variant that ran it before. |
| `when?` | `"before-open" \| "after-open"` | `before-open` (default) for state that outlives a navigation, such as the viewport or emulated media, so a page that measures itself on mount sees it; `after-open` for state in the document. |
| `apply` | `(page: SweepPage, start: SweepStart) => Promise<void>` | Puts the page in this setting. |
| `reset` | `(page: SweepPage, start: SweepStart) => Promise<void>` | Takes the page back to how the sweep found it on this axis. |

### `SweepContainer`

A container's width, as a container query or a resizable pane sees it.

| Field | Type | What it is |
| --- | --- | --- |
| `container` | `string` | The elements to size, all of them. |
| `width` | `number` | Their width in px, at least and at most. |

### `SweepEntry`

One finding as the sweep and its baseline name it.

| Field | Type | What it is |
| --- | --- | --- |
| `case?` | `string` | The case that found it, as `kind=primary,size=sm`, when the sweep has `cases`; a sweep without them leaves it out. |
| `variant` | `string` | The name of the variant that found it. |
| `rule` | `RuleName` | The rule that found it. |
| `kind` | `string` | What went wrong, in the rule's words: `out of order`, `faint focus`. |
| `path` | `string` | A short CSS path to the element, or `page`. |
| `message` | `string` | What was measured, naming the element and the numbers. |

### `SweepIgnore`

The findings left out of the sweep and its baseline, with the reason.
Each field set narrows it; a string must equal the finding's,
and a `RegExp` must match somewhere in it,
as `/edit-in-place__text-input/` matches the input wherever it sits.

| Field | Type | What it is |
| --- | --- | --- |
| `case?` | `string \| RegExp` | Leaves out what this case found, by name (`kind=primary,size=sm`) or pattern, as `/size=lg/`. |
| `variant?` | `string \| RegExp` | Leaves out what this variant found, by name (`320`, `dark rtl`) or pattern. |
| `rule?` | `RuleName` | Leaves out what this rule found. |
| `kind?` | `string \| RegExp` | Leaves out findings of this kind (`faint focus`), or a pattern's. |
| `path?` | `string \| RegExp` | Leaves out findings at this CSS path, or any path a pattern matches. |
| `reason` | `string` | Why it's left out: it comes and goes, or differs by platform. |

### `SweepReport`

What a sweep that held found.

| Field | Type | What it is |
| --- | --- | --- |
| `name` | `string` | The baseline's name, as `SweepOptions.name` gave it or the running test's title made it. |
| `path` | `string` | The baseline file. |
| `status` | `"held" \| "written" \| "updated"` | `written` when it made the baseline, `updated` when it rewrote it. |
| `findings` | `readonly SweepEntry[]` | Every finding, in baseline order. |

### `SweepStart`

The page as the sweep found it, which an axis's reset returns to.

| Field | Type | What it is |
| --- | --- | --- |
| `viewport` | `{ readonly width: number; readonly height: number } \| null` | The viewport size in CSS px before the first variant, or `null` when the page has no fixed viewport. |

### `SweepVariant`

One combination of axis settings the sweep checks the page under.

| Field | Type | What it is |
| --- | --- | --- |
| `axes` | `SweepSetting \| readonly SweepSetting[]` | Its settings: `"1280 forced"`, `[1280, "forced"]`, or one setting. |
| `name?` | `string` | The name findings carry. Default: the axes' names joined by `-`. |
| `rules?` | `readonly RuleName[]` | The rules to run here, the sweep's `rules` or not. Default: those this variant can change. |

### `Watch`

What `watch` returns, and what `toBeClean` reads.

| Field | Type | What it is |
| --- | --- | --- |
| `events` | `readonly WatchEvent[]` | What the page reported so far, in order, leaving out what `ignore` matched. A document answered 400 or above joins once the page shows it, in the place it arrived. |
| `stop` | `() => void` | Stops recording; what was recorded stays. The timer and request trackers stay in the page, since `settle` and `feedback` still read them. |

### `WatchEvent`

One thing a page reported going wrong while a watch ran.

| Field | Type | What it is |
| --- | --- | --- |
| `kind` | `"error" \| "warning" \| "uncaught" \| "failed" \| "status"` | `error` and `warning`, a console message; `uncaught`, an exception or a promise rejection nothing caught; `failed`, a request that got no response; `status`, the page's document or a subresource answered 400 or above. |
| `text` | `string` | The message, the exception, the network error, or the status, as `404 Not Found`. A console message or exception keeps every line. |
| `url` | `string \| null` | The request's URL, or the script an exception came from; null when the browser doesn't say. |
| `line` | `number \| null` | The line in `url` an exception came from; null when the browser doesn't say. |
| `at` | `number` | When it happened, in ms since `watch` started. |

**Types**

| Type | What it is |
| --- | --- |
| `A11yPage` | The slice of a page the a11y gates need. |
| `ContrastLocator` | The slice of a locator `contrastOf` needs: one evaluate. |
| `FreezePage` | The slice of a page `freeze` needs. |
| `FreezeRoute` | The slice of a route `freeze` answers. |
| `LayoutPage` | The slice of a page a layout read needs: one evaluate. |
| `PixelsTarget` | The slice of a locator or page `pixels` shoots. |
| `PlautusErrorCode` | Which failure it is, stable across releases: a code is never reused for another meaning, and `--json` prints it as `error.code`. |
| `PlautusErrorKind` `= "usage" \| "config" \| "browser" \| "input" \| "other"` | What a caller does about an error, one kind per code: `usage`, fix the command; `config`, fix the config; `browser`, install statius or a browser, or check the page; `input`, pass another URL; `other`, report it. |
| `RuleArgs` | The rules `toHold`, `audit` and `hold` take: one rule and its options, `("aligned", { edge: "top" })`, or a list of rules, `(["fits", { rule: "target", options: { min: 44 } }])`. |
| `RuleConfig` | One rule a config entry runs, its own options beside its name: `{ rule: "target", min: 44 }`. A key the rule doesn't read fails when the config loads. |
| `RuleEdge` | An edge the `aligned` rule holds elements to. |
| `RuleJob` | One rule and the options it is held to. |
| `RuleName` | The design rules, by the short name a finding carries. |
| `RuleOptions` `= RuleOptionsByName[R]` | The options rule `R` reads: `RuleOptions<"target">` takes `min` and the defaults. A key the rule doesn't read fails when it runs. |
| `RulesCdpSession` | The slice of a DevTools session the `states` rule uses. |
| `RuleScope` `= RulesPage \| RulesLocator \| readonly RulesLocator[]` | What a rule checks: a page, a locator, or several locators. |
| `RulesLocator` | The slice of a locator the rules use. |
| `RulesPage` | The slice of a page the rules use. |
| `RuleSpec` `= RuleName \| RuleJob` | A rule by its name, or with the options it is held to. |
| `RuleState` | A state the `states` rule forces on an element. |
| `SettleLocator` | The slice of a locator `settle` needs: one evaluate. |
| `SettlePage` | The slice of a page `settle` and `readLens` need: one evaluate. |
| `SweepCase` `= { readonly [K in keyof C]: C[K][number] }` | One case of `cases`: each param set to one of its values, as `{ kind: "primary", size: "sm" }`. |
| `SweepCases` `= Readonly<Record<string, readonly SweepCaseValue[]>>` | The query params a sweep's cases vary, each with its values in order: `{ kind: ["primary", "secondary"], size: ["sm", "lg"] }`. |
| `SweepPage` | The slice of a page a sweep drives. |
| `SweepRule` | A rule a sweep runs, on the page or on what a selector matches, with that rule's own options: `{ rule: "target", options: { min: 44 } }`. |
| `SweepSetting` | One axis of a variant: a token, a width in px, a container, or an axis. |
| `SweepToken` | A setting by its token, as `plautus check --sweep` takes it: a width in px (`"320"`), a viewport size (`"1280x400"`, for a short screen), `zoom` (twice the root font size) or `zoom=1.5`, `pseudo` (longer accented text), `cjk` (full-width Chinese, Japanese and Korean characters, which break between any two), `emoji` (an emoji added to each text), `bidi` (a right-to-left run with digits in each text), `spacing` (WCAG 1.4.12), `forced`, `dark`, `light`, `rtl`, `ltr`, `calm` (reduced motion), `nofonts` (the fallback fonts, as when web fonts fail to load), `scrollbars` (classic 15 px scrollbars), `print` (print media), `coarse` (a touch screen's coarse pointer and no hover, Chromium only), `slow` (every request answers 2 s late, as a slow mobile network does), `offline` (the browser offline once the page opened), `fail=<glob>` (requests whose URL matches answer 500, as `fail=/api/*`), or `default`, the page as it is. A string of several, space-separated, sets each: `"1280 forced"`. |
| `TrackTimersPage` | The slice of a page `trackTimers` needs. |
| `WatchPage` | The slice of a page `watch` needs: its `console`, `pageerror`, `requestfailed` and `response` events, `off` to stop, `url` to tell its document from a frame's, and `addInitScript` and `evaluate` for the trackers. |

## `plautus/test`

statius's `test`, and its `expect` with every plautus matcher on it,
whichever entry the matcher lives in,
so a test file needs one import line and no `expect.extend`.
Needs statius.
The perf, order and native matchers load on their first call.

It also exports every function of [`plautus`](#plautus),
and `matchers` for an `expect` of your own; the types stay in `plautus`.

**Constants**

### `expect`

```ts
const expect: Expect<TestMatchers>
```

statius's `expect` with every plautus matcher on it:
`toHold`, `toMatchBaseline` and `toBeClean` from the root,
`toLatency` and `toScrollFrames` from `plautus/perf`,
`toRequestInOrder`, `toRenderLatestResponse` and `toSendOnce` from
`plautus/order`, and `toMatchNative` from `plautus/native`.
The perf, order and native matchers load on their first call.

```ts
import { expect, test, watch } from "plautus/test";

test("home", async ({ page }) => {
  const run = await watch(page);
  await page.goto("/");
  await expect(page).toHold(["fits", "contrast"]);
  await expect(run).toBeClean();
});
```

### `test`

```ts
const test: TestType<PlaywrightTestArgs>
```

statius's `test`: a fresh context and page per test,
as Playwright's fixtures give, here beside the `expect` that has
every matcher.

## `plautus/perf`

Frame, scroll and interaction timing against budgets,
and warm-row measurement.
Import it in the suites that time a page;
the rest don't load the samplers.

**Matchers**

### `perfMatchers`

```ts
const expect = base.extend(perfMatchers);
```

`toLatency` and `toScrollFrames`, for `expect.extend(perfMatchers)`:
a page, samples or a summary against median, p95 and long-frame budgets.
`toLatency` also takes `sampleInteractions`' report,
and names the slowest interactions when it fails.

### `toLatency()`

```ts
await expect(received).toLatency(budget?: PerfBudget)
```

Holds interaction latency to a budget.
A page is sampled with `sampleLatency`;
samples, a `summarizeFrames` summary or `sampleInteractions`' report are
read as they are, and a failing report names its slowest interactions.
With no budget the median stays at most 50 ms and the p95 100 ms,
with at most 5 long frames.

```ts
await expect(await sampleInteractions(page, steps)).toLatency();
```

### `toScrollFrames()`

```ts
await expect(received).toScrollFrames(budget?: PerfBudget)
```

Holds scrolling to a budget.
A page is scrolled top to bottom with `sampleScrollFrames`;
samples or a summary are read as they are.
With no budget it holds `toLatency`'s.

```ts
await expect(page).toScrollFrames({ maxP95: 60 });
```

**Functions**

### `formatWarmReport()`

```ts
function formatWarmReport(report: WarmReport): string
```

A markdown table of one warm report,
with the measured numbers the report prints.
Numbers come from the report, never invented.

### `measureWarmRows()`

```ts
function measureWarmRows(
  page: WarmPage,
  urls: readonly string[],
  options?: WarmOptions,
): Promise<WarmReport>
```

Shoots each URL on one warm page, measuring the test process's RSS
and heap and the browser's RSS before and after.
Rows per minute come from the wall time,
the same number a report prints.

### `sampleFrames()`

```ts
function sampleFrames(page: PerfPage, options?: SampleOptions): Promise<number[]>
```

Samples requestAnimationFrame deltas in the page for `durationMs`
and returns them in milliseconds.
The first delta is the interval to the first frame after the sampler
starts, so a short duration yields few frames.

### `sampleInteractions()`

```ts
function sampleInteractions(
  page: InteractionPage,
  steps: readonly InteractionStep[],
  options?: InteractionOptions,
): Promise<InteractionReport>
```

Drives real input on the page, `page.mouse.click` at a target's center
and `page.keyboard.type` or `press` into a focused target,
and reads what the browser measured:
Event Timing entries (over 16 ms, grouped by interactionId)
and Long Animation Frames.
With `cpuThrottle` it slows the main thread through CDP first
and resets the rate after, even when a step throws.
WebKit has no Event Timing, Long Animation Frames, or CDP;
the report lists each as unavailable with the reason.

### `sampleLatency()`

```ts
function sampleLatency(
  page: PerfPage,
  options?: LatencySampleOptions,
): Promise<number[]>
```

Measures interaction latency as the time from a style mutation to the
second frame after it, over `samples` iterations,
and returns the latencies in milliseconds.
The element is removed before returning.

### `sampleScrollFrames()`

```ts
function sampleScrollFrames(
  page: PerfPage,
  options?: ScrollSampleOptions,
): Promise<number[]>
```

Scrolls the page top to bottom step by step while sampling,
and returns the time from each scroll to the second frame after it,
in milliseconds.
The scroll and the sample are coupled per step,
so each entry is what a scroll frame costs.

### `summarizeFrames()`

```ts
function summarizeFrames(
  frames: readonly number[],
  longThreshold?: number,
): PerfStats
```

Summarizes frame or latency samples: the mean, the median,
the 95th percentile by nearest rank, the min and the max,
and how many samples pass the long threshold.
The threshold defaults to 50 ms and empty samples report zeros.

**Options**

### `InteractionOptions`

Options for `sampleInteractions`.

| Field | Type | What it is |
| --- | --- | --- |
| `cpuThrottle?` | `number` | Slows the page's main thread this many times through CDP `Emulation.setCPUThrottlingRate` (Chromium only), and resets it to 1 after. Default 1, no throttle. |

### `LatencySampleOptions`

Options for `sampleLatency`.

| Field | Type | What it is |
| --- | --- | --- |
| `samples?` | `number` | How many latency samples to take. Default 60. |

### `PerfBudget`

Budgets for a perf assertion, all optional.

| Field | Type | What it is |
| --- | --- | --- |
| `maxMedian?` | `number` | Median no larger than this still passes. |
| `maxP95?` | `number` | P95 no larger than this still passes. |
| `maxLong?` | `number` | Long frames no more than this still passes. |
| `longThreshold?` | `number` | Long threshold in milliseconds. Default 50. |

### `SampleOptions`

Options for `sampleFrames`.

| Field | Type | What it is |
| --- | --- | --- |
| `durationMs?` | `number` | How long to sample, in milliseconds. Default 2,000. |

### `ScrollSampleOptions`

Options for `sampleScrollFrames`.

| Field | Type | What it is |
| --- | --- | --- |
| `durationMs?` | `number` | How long to scroll and sample, in milliseconds. Default 2,000. |

### `WarmOptions`

Options for `shootPage` and `shootRows`.

| Field | Type | What it is |
| --- | --- | --- |
| `timeoutMs?` | `number` | Each settle wait's cap, in ms. Default 1,000. |
| `viewport?` | `{ readonly width: number; readonly height: number }` | Viewport to set before navigating, when given. |
| `fullPage?` | `boolean` | Shoot the whole page when true. |

**Results**

### `EventTimingEntry`

One Event Timing entry, as the page saw it.

| Field | Type | What it is |
| --- | --- | --- |
| `name` | `string` | The event type: `pointerdown`, `keydown`, `click`. |
| `interactionId` | `number` | The interaction it belongs to, or 0 for none, as a move or hover. |
| `startTime` | `number` | When the input happened, in ms on the page's `performance.now`. |
| `duration` | `number` | Ms from the input to the next paint, rounded to 8 by the browser. |
| `processingStart` | `number` | When its handlers started, in ms on the page's `performance.now`. |
| `processingEnd` | `number` | When its handlers ended, in ms on the page's `performance.now`. |
| `target` | `string` | The target as `tag#id`, `tag[data-plautus=…]`, or `tag`. |

### `InteractionCdpSession`

The DevTools session slice the CPU throttle needs.

| Field | Type | What it is |
| --- | --- | --- |
| `send` | `(method: string, params?: Readonly<Record<string, unknown>>) => Promise<unknown>` |  |
| `detach` | `() => Promise<void>` |  |

### `InteractionPage`

The page slice `sampleInteractions` drives: input and one evaluate.

Plus every field of [`PerfPage`](#perfpage).

| Field | Type | What it is |
| --- | --- | --- |
| `keyboard` | `{ type(text: string): Promise<void>; press(key: string): Promise<void> }` |  |
| `mouse` | `{ click(x: number, y: number): Promise<void> }` |  |
| `context?` | `() => { newCDPSession(page: InteractionPage): Promise<InteractionCdpSession> }` | Needed only for `cpuThrottle`: Chromium's DevTools session. |

### `InteractionReadings`

The raw readings of one interaction run, before summary.

| Field | Type | What it is |
| --- | --- | --- |
| `events` | `readonly EventTimingEntry[] \| null` | Event Timing entries, or null when the page has no Event Timing. |
| `frames` | `readonly LongFrameEntry[] \| null` | Long Animation Frames, or null when the page has none. |
| `count` | `number` | Interactions the page counted: keydowns and pointerdowns. |
| `unavailable` | `readonly PerfUnavailable[]` | The APIs the page lacks, each with the reason. |

### `InteractionReport`

What `sampleInteractions` measured.

| Field | Type | What it is |
| --- | --- | --- |
| `kind` | `"interactions"` | Tells this report apart from samples or stats in `toLatency`. |
| `interactions` | `readonly InteractionSample[]` | Interactions over the threshold, slowest first. |
| `count` | `number` | Interactions the page counted, measured or not. |
| `latencies` | `readonly number[]` | One latency per counted interaction: the measured ones, and PERF_EVENT_THRESHOLD_MS for each that stayed under it, an upper bound. Empty when Event Timing is unavailable. |
| `worst` | `number \| null` | The slowest interaction, or null when Event Timing is unavailable. |
| `p98` | `number \| null` | INP's estimate: the slowest after skipping one per 50 interactions, about the 98th percentile. Null when unavailable. |
| `longFrames` | `LongFrameSummary \| null` | Null when Long Animation Frames are unavailable. |
| `cpuThrottle` | `number` | The CPU slowdown applied, 1 when none was. |
| `unavailable` | `readonly PerfUnavailable[]` | What the run could not measure or apply, each with the reason. |

### `InteractionSample`

One interaction, its Event Timing entries grouped by interactionId.

| Field | Type | What it is |
| --- | --- | --- |
| `id` | `number` | The `interactionId` its entries share. |
| `name` | `string` | "click on button#slow", "keyboard on input#field". |
| `events` | `readonly string[]` | Each event type among its entries, once, in the order seen. |
| `duration` | `number` | The longest entry's duration, from input to the next paint. |
| `inputDelay` | `number` | Ms from the input to its handlers starting, for the first entry that shares the longest one's paint. |
| `processing` | `number` | Ms from the first handler start to the last handler end, among the entries that share the longest one's paint. |
| `presentation` | `number` | Ms from the last handler end to the paint. |

### `LongFrameEntry`

One Long Animation Frame entry, as the page saw it.

| Field | Type | What it is |
| --- | --- | --- |
| `startTime` | `number` | When the frame started, in ms on the page's `performance.now`. |
| `duration` | `number` | The frame's length in ms, from its start to the end of rendering. |
| `blockingDuration` | `number` | Ms the frame blocked input, as the browser reports it. |
| `script` | `string \| null` | The longest script's invoker, or null when none was attributed. |
| `scriptDuration` | `number` | The longest script's duration in ms, 0 when none was attributed. |

### `LongFrameSummary`

The long animation frames of one run.

| Field | Type | What it is |
| --- | --- | --- |
| `count` | `number` | Long animation frames seen during the run. |
| `worst` | `LongFrameEntry \| null` | The longest frame, or null when there were none. |
| `blocking` | `number` | Every frame's `blockingDuration` summed, in ms. |

### `PerfReport`

What a perf check found.

| Field | Type | What it is |
| --- | --- | --- |
| `stats` | `PerfStats` | The summary the budget was checked against. |
| `budget` | `PerfBudget` | The budget checked. |
| `longThreshold` | `number` | The long threshold applied, in ms. |
| `pass` | `boolean` | Whether every cap the budget sets holds. |

### `PerfStats`

Summary numbers for one sample run.

| Field | Type | What it is |
| --- | --- | --- |
| `count` | `number` | Samples summarized; every other field is 0 when this is. |
| `mean` | `number` | The mean sample, in ms. |
| `median` | `number` | The median sample in ms; the mean of the middle two for an even count. |
| `p95` | `number` | The 95th percentile sample in ms, by nearest rank. |
| `max` | `number` | The largest sample, in ms. |
| `min` | `number` | The smallest sample, in ms. |
| `longFrames` | `number` | Samples over the long threshold, 50 ms by default. |

### `PerfUnavailable`

What a page could not measure, and why.

| Field | Type | What it is |
| --- | --- | --- |
| `what` | `"event-timing" \| "long-animation-frame" \| "cpu-throttle"` | The browser API, or the CPU throttle, that could not be used. |
| `reason` | `string` | Why, as the failure message prints it. |

### `WarmReport`

What a warm run measured.

| Field | Type | What it is |
| --- | --- | --- |
| `rows` | `number` | The URLs shot, one row each. |
| `wallMs` | `number` | Wall time in ms to shoot every row, at least 1. |
| `rowsPerMin` | `number` | Rows per minute of `wallMs`, to one decimal. |
| `rssBeforeMb` | `number` | The test process's RSS in MiB before the first row. |
| `rssAfterMb` | `number` | The test process's RSS in MiB after the last row. |
| `rssDeltaMb` | `number` | `rssAfterMb` minus `rssBeforeMb`, in MiB to two decimals. |
| `heapBeforeMb` | `number` | The test process's heap in use, in MiB, before the first row. |
| `heapAfterMb` | `number` | The test process's heap in use, in MiB, after the last row. |
| `browserBeforeMb` | `number \| null` | The page's browser's process tree RSS; null when unmeasured. |
| `browserAfterMb` | `number \| null` | The browser's process tree RSS in MiB after the last row; null when unmeasured. |
| `browserReason` | `string \| null` | Why a browser number is null, or null when both were measured. |
| `diskFreeMb` | `number \| null` | Free disk in MiB at the filesystem root after the run; null when the filesystem reports none. |

**Types**

| Type | What it is |
| --- | --- |
| `InteractionStep` | One input step on a target, driven through real input. |
| `PerfPage` | The slice of a page a perf sampler needs: one evaluate. |
| `WarmPage` | The slice of a page `measureWarmRows` drives. |

## `plautus/order`

The order a page sends requests in and renders their responses in,
for a race a fast network hides, and how many requests one action sends.

**Matchers**

### `orderMatchers`

```ts
const expect = base.extend(orderMatchers);
```

`toRequestInOrder`, `toRenderLatestResponse` and `toSendOnce`,
for `expect.extend(orderMatchers)`: a log,
entries or URLs against an expected order,
a page or its rendered sequence against the responses in arrival order,
each failing with the sequences it read,
and an action against the requests it sent.

### `toRequestInOrder()`

```ts
await expect(received).toRequestInOrder(
  expected: readonly string[] | readonly number[],
  options?: RequestOrderOptions,
)
```

Holds the order requests went out in:
a log, its entries or URLs against the seq numbers or URLs expected,
failing with both sequences.

```ts
expect(log).toRequestInOrder([1, 2, 3]);
```

### `toRenderLatestResponse()`

```ts
await expect(received).toRenderLatestResponse(
  responses: | ResponseOrder | ResponseOrderLog | readonly ResponseOrderEntry[] | readonly number[],
  options?: RenderedSeqOptions,
)
```

Holds what a page rendered to the newest response that reached it:
waits for matching bodies still in flight and two frames,
then reads `[data-plautus-seq]` (or `read`), so a late,
older response that overwrote a newer one fails.

```ts
const responses = startResponseOrder(page, { filter: "/intent" });
await expect(page).toRenderLatestResponse(responses);
```

### `toSendOnce()`

```ts
await expect(received).toSendOnce(
  urlGlob: string,
  action: () => unknown,
  options?: SendOnceOptions,
)
```

Holds an action to one request: hears the page's requests from before
`action` until it resolves and the page goes quiet
(two frames with no timeout or request pending, so a debounced or
retried duplicate counts), then passes
when exactly one URL matched `urlGlob`.
Fails with the count and each method and URL,
or says no request matched.
`method` counts one method only.
Takes no `.not`.

```ts
const save = () => page.dblclick("#save");
await expect(page).toSendOnce("/api/save", save);
```

**Functions**

### `compareRenderedResponse()`

```ts
function compareRenderedResponse(
  arrivals: ResponseOrderLog | readonly ResponseOrderEntry[] | readonly number[],
  rendered: number | undefined,
): RenderedResponseReport
```

Holds what a page rendered to the responses it got:
passes only when the rendered sequence is the highest sequence whose
response arrived.
A delayed earlier response that lands after a later one
and overwrites it fails, as does a page that shows no sequence
or a log with no responses.
Arrivals are a log, its entries, or the sequences in arrival order.

### `compareRequestOrder()`

```ts
function compareRequestOrder(
  actual: readonly string[] | readonly RequestOrderEntry[] | RequestOrderLog,
  expected: readonly string[] | readonly number[],
  options?: RequestOrderOptions,
): RequestOrderReport
```

Compares a request order against an expected order.
The actual order is the send order of the log, entries, or URLs,
filtered by `filter` when given, then read as paths
so a full URL matches its `/intent?seq=N` path.
The expected order is either the same paths in order,
or the `seq` numbers in order, which are extracted from the actual URLs.
The report passes only on an exact sequence match in count and order.

### `createRequestOrderLog()`

```ts
function createRequestOrderLog(capacity?: number): RequestOrderLog
```

Creates a ring buffer of `capacity` entries.
Each `push` records one request; once the buffer is full the oldest
entry is overwritten, so `size` never passes `capacity`
and `entries()` is always the last `size` requests in send order.
The capacity defaults to 512.

### `createResponseOrderLog()`

```ts
function createResponseOrderLog(
  capacity?: number,
  seq?: SeqReader,
): ResponseOrderLog
```

Creates a ring buffer of `capacity` responses (default 512) that records
each response's arrival order and the sequence `seq` reads from its URL
(default `extractSeq`).

### `extractSeq()`

```ts
function extractSeq(url: string): number | undefined
```

Reads the integer a URL names as `seq`, as in `/intent?seq=N`.
Returns undefined when the URL names no sequence.

### `readRenderedSeq()`

```ts
function readRenderedSeq(page: RenderedSeqPage): Promise<number | undefined>
```

Reads the sequence the page rendered from the first element with a
`data-plautus-seq` attribute, after two animation frames
so a render queued by the last response lands first.
Undefined when no element names an integer.

### `startRequestOrder()`

```ts
function startRequestOrder(
  page: RequestOrderPage,
  options?: RequestOrderOptions,
): { log: RequestOrderLog; stop(): void }
```

Attaches a ring buffer to a page's `request` events
and returns the log plus a `stop` that detaches.
Options set the capacity (default 512) and a `filter` that keeps only
matching URLs in the log.
Fast typing that fires many intents leaves them in send order here.

### `startResponseOrder()`

```ts
function startResponseOrder(
  page: ResponseOrderPage,
  options?: ResponseOrderOptions,
): ResponseOrder
```

Attaches a response order log to a page's `response` events,
in the order responses reached the page,
and counts the matching requests still in flight,
so a check can wait for every body before it reads what the
page rendered.
Options set the capacity (default 512), a `filter` on URLs,
and the `seq` reader (default `extractSeq`).

**Options**

### `RenderedSeqOptions`

Options for `toRenderLatestResponse`.

| Field | Type | What it is |
| --- | --- | --- |
| `read?` | `( page: RenderedSeqPage) => number \| undefined \| Promise<number \| undefined>` | Reads the sequence the page rendered, after two frames. Default `readRenderedSeq`: the first `[data-plautus-seq]`. |
| `timeout?` | `number` | How long to wait for pending responses. Default the expect's. |

### `RequestOrderOptions`

Options for a request order log and a comparison.

| Field | Type | What it is |
| --- | --- | --- |
| `capacity?` | `number` | Capacity of a new log. Default 512. |
| `filter?` | `string \| RegExp` | Keep only requests whose URL contains or matches this. |

### `ResponseOrderOptions`

Options for a response order log attached to a page.

Plus every field of [`RequestOrderOptions`](#requestorderoptions).

| Field | Type | What it is |
| --- | --- | --- |
| `seq?` | `SeqReader` | Reads each response URL's sequence. Default `extractSeq`. |

### `SendOnceOptions`

Options for `toSendOnce`.

| Field | Type | What it is |
| --- | --- | --- |
| `method?` | `string` | Count only requests with this HTTP method, as `POST`, so a save followed by a reload of the same URL counts the save alone. Default any method. |
| `timeoutMs?` | `number` | The longest wait in ms after the action for the page to go quiet. Default the `expect`'s timeout. |

**Results**

### `RenderedResponseReport`

What a rendered response check found.

| Field | Type | What it is |
| --- | --- | --- |
| `arrivals` | `readonly number[]` | The sequences in arrival order. |
| `rendered` | `number \| undefined` | The sequence the page shows, or undefined when it shows none. |
| `latest` | `number \| undefined` | The highest sequence whose response arrived. |
| `pass` | `boolean` | Whether a response arrived and `rendered` is `latest`. |
| `stale` | `readonly number[]` | Sequences that arrived after a higher one, in arrival order. |
| `dropped` | `number` | Responses the log's ring overwrote before the check. |

### `RequestOrderEntry`

One request as the page sent it.

| Field | Type | What it is |
| --- | --- | --- |
| `url` | `string` | The request's full URL. |
| `method` | `string` | The HTTP method; `push` defaults it to `GET`. |
| `at` | `number` | Milliseconds from `performance.now()` when pushed. |
| `order` | `number` | Monotonic send index, first request 0. |

### `RequestOrderLog`

A log of requests in send order, capped at its capacity.

| Field | Type | What it is |
| --- | --- | --- |
| `push` | `(url: string, method?: string) => void` | Adds a request, `GET` by default; once full, drops the oldest. |
| `entries` | `() => readonly RequestOrderEntry[]` | The requests held, in send order. |
| `urls` | `() => readonly string[]` | The URLs of the requests held, in send order. |
| `clear` | `() => void` | Empties the log and restarts `order` and `dropped` at 0. |
| `size` | `number` | Requests held now, at most `capacity`. |
| `capacity` | `number` | The most requests the log holds. |
| `dropped` | `number` | Requests overwritten since the last clear, once the ring wrapped. |

### `RequestOrderReport`

What a request order comparison found.

| Field | Type | What it is |
| --- | --- | --- |
| `actual` | `readonly string[]` | The matching requests' paths in send order, or against expected seqs, each path's seq as a string, `-1` where it names none. |
| `expected` | `readonly string[]` | The expected paths or seqs, as strings. |
| `pass` | `boolean` | Whether `actual` equals `expected` in count and order. |
| `count` | `number` | Expected requests checked. |
| `dropped` | `number` | Requests the log's ring overwrote before the comparison. |

### `ResponseOrder`

A response order log attached to a page.

| Field | Type | What it is |
| --- | --- | --- |
| `log` | `ResponseOrderLog` | The matching responses, in the order they reached the page. |
| `pending` | `number` | Matching requests sent whose body hasn't finished or failed. |
| `idle` | `(timeoutMs: number) => Promise<boolean>` | Resolves true once no matching request is pending, or false when `timeoutMs` passes first. |
| `stop` | `() => void` | Removes the page listeners, when the page has `off`. |

### `ResponseOrderEntry`

One response as it reached the page.

| Field | Type | What it is |
| --- | --- | --- |
| `url` | `string` | The response's full URL. |
| `seq` | `number \| undefined` | The sequence the URL names, or undefined when it names none. |
| `status` | `number` | The HTTP status; `push` defaults it to 200. |
| `at` | `number` | Milliseconds from `performance.now()` when pushed. |
| `order` | `number` | Monotonic arrival index, first response 0. |

### `ResponseOrderLog`

A log of responses in arrival order, capped at its capacity.

| Field | Type | What it is |
| --- | --- | --- |
| `push` | `(url: string, status?: number) => void` | Adds a response, status 200 by default; once full, drops the oldest. |
| `entries` | `() => readonly ResponseOrderEntry[]` | The responses held, in arrival order. |
| `seqs` | `() => readonly number[]` | The sequences in arrival order, skipping URLs that name none. |
| `clear` | `() => void` | Empties the log and restarts `order` and `dropped` at 0. |
| `size` | `number` | Responses held now, at most `capacity`. |
| `capacity` | `number` | The most responses the log holds. |
| `dropped` | `number` | Responses overwritten since the last clear, once the ring wrapped. |

**Types**

| Type | What it is |
| --- | --- |
| `RenderedSeqPage` | The slice of a page that reading a rendered sequence needs. |
| `RequestOrderPage` | The slice of a page a request order log needs: `request` events. |
| `ResponseOrderPage` | The slice of a page a response order log needs: `request`, `response`, `requestfinished`, and `requestfailed` events. |
| `SeqReader` `= (url: string) => number \| undefined` | Reads the sequence a URL names; `extractSeq` by default. |

## `plautus/native`

SwiftUI views rendered at 2x without a window or a simulator,
and their web twins held to the render.
macOS with Xcode's command line tools only.

**Matchers**

### `nativeMatchers`

```ts
const expect = base.extend(nativeMatchers);
```

`toMatchNative`, for `expect.extend(nativeMatchers)`.

### `toMatchNative()`

```ts
await expect(received).toMatchNative(row: NativeRow, options?: NativeWebOptions)
```

Holds a page's web twin of a native row to the row's SwiftUI render,
as `compareNativeWeb` does, and fails with the differing share
and the diff sheet's path.

```ts
await expect(page).toMatchNative({ view: "CardView", theme: "dark" });
```

**Functions**

### `compareNativeWeb()`

```ts
function compareNativeWeb(
  page: NativeWebPage,
  row: NativeRow,
  options?: NativeWebOptions,
): Promise<NativeWebReport>
```

Shoots the web twin of `row` on `page` and compares it with the native
render of the row: the twin is the received image,
the native render the expected, both composited over the row's
background with `compareImages`' tolerance,
passing at 0.25% differing unless `maxDiffsPercent` says.
The page must be at device scale 2
(`test.use({ deviceScaleFactor: 2 })`), so one CSS pixel is one point at
2x, as the native render is.
A failing compare writes `<view>.<theme>.web.png`, `.native.png`,
and `.diff.png` under `.plautus/artifacts/<test file>/`.
Throws when the page isn't at 2x or the twin isn't on it.

### `ensureNativeRenderer()`

```ts
function ensureNativeRenderer(
  options?: NativeSources & Pick<NativeRenderOptions, "cacheDir" | "swiftc">,
): Promise<string>
```

Builds the renderer for `views`
(default the built-ins, or the named `views` with a consumer source)
into a cache directory named by a hash of every Swift file
and the compiler's version, or reuses the build an earlier call left
there, and returns the binary's path.

### `nativeManifest()`

```ts
function nativeManifest(
  rows: readonly NativeRow[],
  outDir: string,
): readonly NativeManifestRow[]
```

The JSON manifest one renderer process reads: one entry per row,
each writing `outDir/nativeFileName(row)`.
Throws on a row that isn't a Swift type name,
a theme or size the renderer can't draw,
or two rows that would write one file.

### `nativeRendererAvailable()`

```ts
function nativeRendererAvailable(): boolean
```

Whether this host can build and run the native renderer:
macOS with a Swift toolchain installed.
Off macOS or without one the native suite skips,
as the browser suites skip without a browser.

### `nativeRows()`

```ts
function nativeRows(): readonly NativeRow[]
```

All ten built-in rows, view-major, light before dark per view.

### `renderNativeRow()`

```ts
function renderNativeRow(
  row: NativeRow,
  options?: NativeRenderOptions,
): Promise<NativeRenderResult>
```

Renders one row, as a batch of one, to a PNG in a fresh temp directory
or `options.outDir`, and reads the bytes back.

### `renderNativeRows()`

```ts
function renderNativeRows(
  options?: NativeBatchOptions,
): Promise<readonly NativeRenderResult[]>
```

Renders `options.rows` (default the built-in ten) in one renderer
process from one JSON manifest, into a fresh temp directory
or `options.outDir`, and reads each PNG back, in row order.
Throws on a row the manifest refuses, a failed render,
or a PNG that isn't the row's points at 2x.

**Constants**

### `NATIVE_SCALE`

```ts
const NATIVE_SCALE: number
```

Device scale for every native render.

### `NATIVE_THEMES`

```ts
const NATIVE_THEMES: readonly NativeTheme[]
```

The two themes, light first, as the web rows pair them.

### `NATIVE_VIEW_NAMES`

```ts
const NATIVE_VIEW_NAMES: readonly NativeViewName[]
```

The five built-in views, in the web rows' order:
shapes, a palette and a gradient whose web twins plautus's own tests
hold to them.

**Options**

### `NativeBatchOptions`

Options for a batch: the rows, rendered by one process.

Plus every field of [`NativeRenderOptions`](#nativerenderoptions).

| Field | Type | What it is |
| --- | --- | --- |
| `rows?` | `readonly NativeRow[]` | The rows to render. Default `nativeRows()`, the built-in ten. |

### `NativeRenderOptions`

Options for building and rendering native rows.

Plus every field of [`NativeSources`](#nativesources).

| Field | Type | What it is |
| --- | --- | --- |
| `outDir?` | `string` | Directory renders write into. Default a fresh temp dir. |
| `cacheDir?` | `string` | Directory the renderer builds under, in a subdirectory named by its inputs' hash. Default the per-user build cache. |
| `swiftc?` | `string` | Path to `swiftc`. Default the active developer toolchain's. |

### `NativeWebOptions`

Options for comparing a native view against its web twin.

Plus every field of [`Omit`](#omit)
and [`NativeRenderOptions`](#nativerenderoptions).

| Field | Type | What it is |
| --- | --- | --- |
| `twin?` | `string \| NativeTwinLocator` | The web twin: a selector or a locator. Default `[data-plautus="<view>"]`. |
| `native?` | `NativeRenderResult` | A render of the row made earlier, such as by one `renderNativeRows` batch for a whole suite. Default: render the row now. |
| `testFile?` | `string` | The test file artifacts sit beside. Default `Bun.main`, the file `bun test` is running. |

**Results**

### `NativeManifestRow`

One row as the renderer's JSON manifest carries it.

| Field | Type | What it is |
| --- | --- | --- |
| `view` | `string` | The SwiftUI view type name the generated main constructs. |
| `theme` | `NativeTheme` | The color scheme the view renders in. |
| `width` | `number` | Points. |
| `height` | `number` | Points. |
| `background` | `NativeRgb` | The row's background, or white in light and black in dark. |
| `out` | `string` | Absolute path the PNG is written to. |

### `NativeRenderResult`

What one native render wrote.

| Field | Type | What it is |
| --- | --- | --- |
| `view` | `string` | The row's SwiftUI view type name. |
| `theme` | `NativeTheme` | The color scheme the view rendered in. |
| `file` | `string` | Path to the PNG the renderer wrote. |
| `png` | `Uint8Array` | The PNG bytes read back from `file`. |
| `width` | `number` | Pixel width, the row's points at 2x. |
| `height` | `number` | Pixel height, the row's points at 2x. |

### `NativeRow`

One native row: a view in a theme, at a size, over a background.

| Field | Type | What it is |
| --- | --- | --- |
| `view` | `string` | The SwiftUI view's type name, such as `CardView` or `Previews.Card`. The generated main calls `CardView()`, so the view initializes with no arguments. |
| `theme` | `NativeTheme` | The color scheme SwiftUI renders the view in. |
| `size?` | `NativeSize` | The view's frame in points. Default `NATIVE_POINT_SIZE`. |
| `background?` | `NativeRgb` | The opaque color behind the view. Default white in light and black in dark. |

### `NativeSize`

A width and a height, in points or pixels as the name says.

| Field | Type | What it is |
| --- | --- | --- |
| `width` | `number` |  |
| `height` | `number` |  |

### `NativeSources`

Which Swift files the renderer compiles, and which views it names.

| Field | Type | What it is |
| --- | --- | --- |
| `source?` | `string` | The Swift file that defines the views. Default the bundled `src/native/views.swift` and its five built-in views. |
| `sources?` | `readonly string[]` | More Swift files the views need, compiled with `source`. |
| `views?` | `readonly string[]` | View type names the build can render besides the rows' own. Name every view a suite renders to share one build among them. |

### `NativeTwinLocator`

The element a web twin is shot from: a statius or Playwright locator.

| Field | Type | What it is |
| --- | --- | --- |
| `boundingBox` | `() => Promise<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number } \| null>` |  |
| `screenshot` | `() => Promise<Uint8Array>` |  |

### `NativeWebPage`

The page a web twin is on: a statius or Playwright page.

| Field | Type | What it is |
| --- | --- | --- |
| `locator` | `(selector: string) => NativeTwinLocator` |  |
| `evaluate` | `(fn: () => number) => Promise<number>` | Asked once, for `devicePixelRatio`. |

### `NativeWebReport`

What comparing a native view against its web twin found.

Plus every field of [`ImageDiffReport`](#imagediffreport).

| Field | Type | What it is |
| --- | --- | --- |
| `view` | `string` | The row's SwiftUI view type name. |
| `theme` | `NativeRow["theme"]` | The row's color scheme, which the native render used. |
| `points` | `NativeSize` | The native view's size in points. |
| `twinSize` | `NativeSize` | The twin's CSS size, which should be the view's points. |
| `webPng` | `Uint8Array` | The web shot, the received side. |
| `nativePng` | `Uint8Array` | The native render, the expected side. |
| `nativePath` | `string` | Where the native render is: the artifact on failure, else its file. |
| `webPath?` | `string` | Where the web shot was written; set on failure. |
| `maxDiffsPercent` | `number` | The differing share, in percent, the compare passed at. |

**Types**

| Type | What it is |
| --- | --- |
| `NativeRgb` `= readonly [number, number, number]` | An opaque color, each channel 0 to 255. |
| `NativeTheme` `= "light" \| "dark"` | The color scheme a native render uses. |
| `NativeViewName` | A built-in view the bundled `views.swift` defines. |

## `plautus/rules`

The design rules alone, for a script or tool that runs rules
and loads nothing else.

It also exports, as the root does: [`AlignedOptions`](#alignedoptions),
[`audit`](#audit), [`AxeOptions`](#axeoptions),
[`configure`](#configure), [`ContrastOptions`](#contrastoptions),
[`DialogOptions`](#dialogoptions),
[`FeedbackOptions`](#feedbackoptions), [`hold`](#hold),
[`HoldStillOptions`](#holdstilloptions),
[`PageOverflowOptions`](#pageoverflowoptions),
[`PitchOptions`](#pitchoptions),
[`ProximityOptions`](#proximityoptions),
[`ReadableOptions`](#readableoptions), `RuleArgs`,
[`RuleDefaults`](#ruledefaults), `RuleEdge`,
[`RuleFinding`](#rulefinding), `RuleJob`, `RuleName`, `RuleOptions`,
[`RulePrinciple`](#ruleprinciple), [`RULES`](#rules), `RulesCdpSession`,
`RuleScope`, `RulesLocator`, `RulesPage`, `RuleSpec`, `RuleState`,
[`ShiftOptions`](#shiftoptions),
[`SingleRingOptions`](#singleringoptions),
[`SpacingOptions`](#spacingoptions), [`StatesOptions`](#statesoptions),
[`StrayScrollOptions`](#strayscrolloptions),
[`TabOptions`](#taboptions), [`TabularOptions`](#tabularoptions),
[`TargetSizeOptions`](#targetsizeoptions),
[`TokensOptions`](#tokensoptions), [`TouchOptions`](#touchoptions).

**Matchers**

### `ruleMatchers`

```ts
const expect = base.extend(ruleMatchers);
```

`toHold`, for `expect.extend(ruleMatchers)` where the rules are all a
suite needs; the root's `matchers` includes it.
A scope with nothing to measure fails.

### `toHold()`

```ts
await expect(received).toHold(...args: RuleArgs)
```

Holds a page, a locator, or locators to one rule or several,
and fails naming each broken rule's principle,
each offending element by a short CSS path, and what was measured.
Options passed with a rule win over `configure`'s.

```ts
await expect(page).toHold(["fits", "clickable", "target"]);
const links = page.locator("nav a");
await expect(links).toHold("aligned", { edge: "baseline" });
```

**Functions**

### `principleLine()`

```ts
function principleLine(rule: RuleName): string
```

A rule's principle as the line every failure ends with,
`Alignment (Gestalt continuity)`, for a report built from
`audit`'s findings.

**Types**

| Type | What it is |
| --- | --- |
| `RuleOptionsByName` | Each rule's options by its name. Every rule also reads the defaults, which each options interface extends. |

## `plautus/config`

The types of `plautus.config.ts`, which `plautus check` reads.

It also exports, as the root does: [`CleanConfig`](#cleanconfig),
[`PlautusConfig`](#plautusconfig), [`PresetConfig`](#presetconfig),
`RuleConfig`.

## `plautus/errors`

The error every API and the CLI throw,
with a stable code and what to do about it.

It also exports, as the root does: [`PlautusError`](#plautuserror),
`PlautusErrorCode`, `PlautusErrorKind`.

**Functions**

### `toPlautusError()`

```ts
function toPlautusError(error: unknown): PlautusError
```

Returns `error` when it is a PlautusError,
else wraps it as `PL_INTERNAL` with the original as its `cause`,
so a caller handles one type.

## Related

- [Design rules](rules.md): what each rule measures,
  and its options in use
- [CLI](cli.md): `plautus check`, `why`, and `plautus.config.ts`
- [Baselines on disk](baselines.md): where `toMatchBaseline` keeps
  each file
- [Enforcing design](enforcing.md): the order to adopt the checks in
- [Clean runs](watch.md): what `watch` records and `toBeClean` holds
