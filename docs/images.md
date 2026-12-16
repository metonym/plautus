# Image comparison

`toMatchImage` holds a PNG to an expected PNG or a stored baseline,
pixel by pixel, and fails with the share that changed
and a diff sheet to open.

## Compare two images

```ts
import { matchers } from "plautus";
import { expect } from "statius";

const parityExpect = expect.extend(matchers);
parityExpect(actualPng).toMatchImage(expectedPng);
```

`toMatchScreenshot` does the same on a page or locator:
it takes the screenshot, and is awaited.

```ts
await parityExpect(page).toMatchScreenshot("home");
```

`toMatchImage` compares PNG bytes pixel by pixel against PNG bytes
or against a named baseline on disk ([baselines](baselines.md)).
Given anything else, it fails saying what it takes.
Options set the tolerance, masks, trim, the share that may differ,
and where to write a diff sheet:

```ts
parityExpect(actualPng).toMatchImage(expectedPng, {
  tolerance: 40,
  mask: [{ x: 0, y: 0, width: 16, height: 16 }],
  trim: 2,
  maxDiffsPercent: 3,
  diffPath: "parity-diff.png",
});
```

The share defaults to 3% against an expected image,
which another renderer may have drawn,
and to 0 against a named baseline, which the same browser drew.

The report is the differing share percent, the mean difference over 255,
and the diff sheet path when one was written.
A failure leads with the verdict, then what to open and how to accept:

```text
✗ 0.47% of pixels changed · none allowed

  see tests/.plautus/artifacts/home.spec.ts/home.chromium-darwin.diff.png
  PLAUTUS_UPDATE=1 to accept
```

Both images composite over an opaque `background` (white by default)
before comparing, so a transparent pixel counts as the color behind it.
Images of different sizes fail, so a truncated or overflowing render
can't pass on the part that matches;
`sizes: "overlap"` compares the top-left overlap alone.

## Native pixel diff

`compareImages` decodes both PNGs, then runs its pixel loop natively in
process: the C core at `src/native/diff.c` is built once per source
revision and loaded through Bun FFI,
so no process spawns and no new dependency joins.

```ts
import { compareImages, diffNativeAvailable } from "plautus";

const report = compareImages(actualPng, expectedPng);
diffNativeAvailable(); // true when the C core loaded
```

The rule is `compareImages`' rule: both pixels composite over the
background, a pixel differs when its largest channel difference passes
the tolerance, and masked and trimmed pixels leave the share
and the mean.
A TypeScript loop gives the same counts,
held to the C core on noisy test pairs.
Off darwin or linux, or without a C compiler,
`diffNativeAvailable()` reports false and the TypeScript loop runs with
the same counts.

The same C core unfilters PNG rows for `decodePng`,
with a TypeScript fallback that gives the same RGBA for every filter
type and color type the decoder reads.

Byte-equal PNGs skip all of it: `compareImages` checks the bytes first,
and an equal pair passes at 0% with the size read from the header,
no decode, and no diff sheet, since the sheet would show no difference.
Two native renders of one row byte-repeat, so they compare this way.

One call after a warm-up, median of 10 to 15 runs,
on a screenshot-like page, rows filtered adaptively as libpng does
(Apple M2, load 3.5 to 4.5):

| Call                                 | 740x500 | 1280x8000 |
| ------------------------------------ | ------: | --------: |
| `compareImages`, equal bytes         | 12.0 µs |   70.0 µs |
| `compareImages`, 1% of pixels differ | 3.20 ms |   64.5 ms |
| `decodePng`                          |  767 µs |   15.4 ms |
| `decodePng` in TypeScript            | 4.22 ms |   66.0 ms |

## Read pixels

`screenshotPixels(locator)` screenshots a locator, or a page,
and decodes it.
`pixelAt(image, x, y)` gives one pixel's color as `getComputedStyle`
writes one, `rgb(r, g, b)`, or `rgba(r, g, b, a)` when it isn't opaque,
so a pixel compares with a style the test read.

`countPixels(image, colors, { tolerance, band })` counts the pixels that
match any of the CSS colors, within `tolerance` (default 0) on each of
red, green and blue.
`band` counts only the pixels that many from the edge, such as a ring.
It returns the `count`, its `share` of the pixels counted, the `total`,
and a `histogram` of every color, commonest first, as `commonest`:

```ts
import { countPixels, pixelAt, screenshotPixels } from "plautus";

const image = await screenshotPixels(page.locator(".search"));
pixelAt(image, 0, 0); // "rgb(255, 255, 255)"
countPixels(image, focusColor, { tolerance: 2 }).count; // 0: no ring inside
countPixels(image, [], { band: 4 }).commonest?.share; // how flat the edge is
```

## Related

- [Baselines on disk](baselines.md)
- [Page capture](pages.md)
- [SwiftUI against web](native.md)
