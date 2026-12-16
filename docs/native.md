# SwiftUI against web

For a team that ships a SwiftUI app beside its web app,
plautus renders the SwiftUI views headlessly and holds each web twin to
its native render.

## Native ImageRenderer

`renderNativeRows()` renders your SwiftUI views headlessly:
SwiftUI's `ImageRenderer` at 2x, no window, no simulator.
Give it the Swift file that defines the views
(and any other Swift files they need) and the rows to draw,
each a view type name and a theme:

```ts
import { renderNativeRows } from "plautus/native";

const renders = await renderNativeRows({
  source: "Sources/Badge/BadgeView.swift",
  sources: ["Sources/Badge/Colors.swift"],
  rows: [
    { view: "BadgeView", theme: "light", size: { width: 120, height: 40 } },
    { view: "BadgeView", theme: "dark", size: { width: 120, height: 40 } },
  ],
  outDir: "renders",
});
```

plautus generates a `main.swift` that calls `BadgeView()`,
so each view initializes with no arguments
(wrap one that needs arguments in a small preview struct),
and reads its theme from the `colorScheme` environment.
Pass view files, not the file with your app's `@main`.
It compiles the generated main with the runtime at
`src/native/render.swift` and your files once,
into a per-user cache keyed by a hash of every Swift file,
the generated main, and `swiftc --version`,
so an edited view or a new toolchain builds anew.
One renderer process then draws every row from one JSON manifest
(`nativeManifest(rows, outDir)`), each over an opaque `background`
(white in light, black in dark), and writes one PNG per row,
`BadgeView.light.120x40.png` for the first row above.
Name every view a suite renders in `views` so they share one build.

With no `source`, it compiles `src/native/views.swift`,
five built-in views drawn as shapes only, in light and dark;
`renderNativeRows()` with no options renders those ten rows,
400x300 pixels each for a 200x150 point view at 2x.
In one batch they take 98 ms against 500 ms for one process per row,
measured with `ostia time`.
Two passes byte-repeat, so the report is share 0.00%
and mean 0.00 / 255 on all ten rows;
a wrong theme or a wrong view fails loudly,
so the PNGs carry their view and theme.
Off macOS or without `swiftc`, `nativeRendererAvailable()` reports false
and the native suites skip.

## Native against web

`compareNativeWeb(page, row, options)` holds a view's web twin to its
native render.
It shoots the twin
(`[data-plautus="<view>"]` by default, or the `twin` selector or locator
you pass), renders the row (or takes a `native` render made earlier),
and compares the two with `compareImages` over the row's background.
Size the twin to the view's points in CSS pixels,
and open the page at device scale 2, as the render is:

```ts
import { matchers } from "plautus";
import { nativeMatchers, renderNativeRows } from "plautus/native";
import { expect, test } from "statius/test";

const parityExpect = expect.extend({ ...matchers, ...nativeMatchers });
test.use({ deviceScaleFactor: 2 });

test("the card matches native", async ({ page }) => {
  const [native] = await renderNativeRows({
    rows: [{ view: "CardView", theme: "dark" }],
  });
  await page.goto("/card?theme=dark");
  await parityExpect(page).toMatchNative(
    { view: "CardView", theme: "dark" },
    { native },
  );
});
```

`toMatchNative` is the matcher form.
A failure writes the web shot, the native render,
and the diff sheet under `.plautus/artifacts/<test file>/`
(`CardView.dark.web.png`, `.native.png`, `.diff.png`)
and names all three, as a failing baseline does.
A page at another device scale fails with the fix to make.

The default share that may differ is 0.25%, not the image default of 3%.
HTML/CSS twins of the five built-in views measure 0.05% or less in light
and dark, in Chromium and WebKit, while a 4 px padding drift on the top
or left of any of them measures 0.47% to 6.5%,
and most of those pass at 3%.
Text is where the two differ: a label in the system font measures about
2.5% in WebKit and 2.8% in Chromium against SwiftUI's text,
from glyph rasterization alone.
Chromium has no `-apple-system`, so a twin falls back to a serif there;
use `system-ui`.
Mask text, or raise `maxDiffsPercent` for a view with text.

## Related

- [Image comparison](images.md)
- [Page capture](pages.md)
