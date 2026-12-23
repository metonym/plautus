# Design rules

A layout check holds a page to its last accepted layout,
so it catches drift, but not a rule broken from the start.
The design rules hold a page to principles instead:
values from the design tokens, edges that line up,
icons on their labels, groups set apart, rows at one pitch,
text that fits and reads, numbers that line up,
content that survives longer text and larger type,
controls nothing covers, focus a keyboard user can see,
dialogs that hold focus and give it back, boxes that hold still,
a layout that doesn't jump, a page that shows it's busy while it waits,
and sharp images.
Each rule measures geometry and computed styles in the page,
and a failure names each element by a short CSS path with the numbers
it measured.
The last line of every message names the principle the rule enforces.
The first rules started as the layout checks
of carbon-components-svelte.

```ts
import { expect } from "plautus/test";

await expect(page.getByRole("row")).toHold("pitch");
```

```text
✗ 1 of 3 pitches break the rhythm

  tbody > tr:nth-of-type(2): next row 40px below, the first pitch is 32px

  rows at one pitch read as one list; a row off it reads as something else
  Rhythm (Gestalt similarity)
```

`toHold` takes one rule and its options,
`toHold("target", { min: 44 })`, or a list of rules,
`toHold(["fits", "clickable", { rule: "target", options: { min: 44 } }])`,
on a page, a locator, or an array of locators.
It fails when its scope holds nothing to measure,
so a selector that stopped matching can't pass,
and with several rules it prints only the ones that broke.
Resting rules share one walk of the page.
`audit(scope, …rules)` takes the same rules and returns every finding
instead of failing: `{ rule, kind, path, message }`,
where `kind` and `path` stay the same across runs and machines.
`hold(scope, …rules)` throws what `toHold` prints,
for a script or an agent outside `expect`.
`RULES` maps each rule's name to its principle, source and reason.
Each rule reads its own options and the defaults,
typed by its name as `RuleOptions<"target">`;
a key the rule doesn't read fails, naming the keys it does,
since it would otherwise do nothing.

| Principle              | Rule        | Page-wide        |
| ---------------------- | ----------- | ---------------- |
| Consistency            | `tokens`    | yes, with tokens |
| Gestalt: alignment     | `aligned`   | no               |
| Gestalt: alignment     | `nearly`    | opt-in           |
| Gestalt: proximity     | `proximity` | no               |
| Gestalt: proximity     | `icons`     | opt-in           |
| Gestalt: rhythm        | `pitch`     | no               |
| Gestalt: rhythm        | `spacing`   | yes              |
| Gestalt: common region | `borders`   | yes              |
| Legibility             | `fits`      | yes              |
| Legibility             | `readable`  | yes              |
| Legibility             | `contrast`  | yes              |
| Legibility             | `tabular`   | opt-in           |
| Legibility             | `breaks`    | opt-in           |
| Legibility             | `collide`   | opt-in           |
| Robustness             | `overflow`  | yes              |
| Robustness             | `scroll`    | yes              |
| Operability            | `clickable` | yes              |
| Operability            | `target`    | yes              |
| Operability            | `ring`      | yes              |
| Operability            | `focus`     | yes              |
| Operability            | `order`     | opt-in           |
| Operability            | `touch`     | yes, Chromium    |
| Operability            | `dialog`    | opt-in           |
| Stability              | `states`    | yes, Chromium    |
| Stability              | `still`     | yes              |
| Stability              | `shift`     | opt-in, Chromium |
| Feedback               | `feedback`  | opt-in           |
| Fidelity               | `images`    | yes              |
| Accessible to everyone | `axe`       | with `--axe`     |

## Consistency

Nielsen's fourth heuristic, consistency and standards:
a value off the design tokens is a one-off that drifts from every
other screen.
Source:
[Consistency and standards](https://www.nngroup.com/articles/consistency-and-standards/)
(Nielsen, 1994).

`toHold("tokens", { colors, fontSizes, lineHeights, fontWeights, fromRoot })`
holds every element's text color (when it has text),
background color and drawn border colors, and the font size,
line height and weight of its text, to the sets given.
A kind left out isn't checked; passing none fails.
A font size number is px; a line height number is a ratio of the font
size, as CSS reads one, and a length is a length.
`fromRoot: true` reads the root's custom properties as tokens too:
each `--*` that computes to a color is a color,
a length is a size or a line height,
and a number is a weight or a line height ratio.
Transparent paint, a border in `currentColor`, `line-height: normal`,
and system colors under forced colors are left alone.
In a config, `tokensFile` reads the sets from a file instead of listing
them: CSS custom properties, JSON whose leaves are values
(a leaf may be `{ value }` or a W3C design token's `{ $value }`),
or JSON already split by `colors`, `fontSizes`,
`lineHeights` and `fontWeights`.
A token's kind comes from its `$type`,
on it or its group
(`color`, `fontWeight`, `typography`; `fontFamily`, `duration` and the
like are skipped), else from its name: `font-size`, `line-height`,
`weight` and `color` name a kind, and `spacing`, `radius`,
`gap` and other layout names are skipped.
A token with neither classifies as `fromRoot` classifies it,
and sets listed in the config join what the file gives.
Each off value is named once, at the first element that uses it,
with how many use it and the nearest token (`off-token color`).

```ts
await expect(page).toHold("tokens", {
  colors: ["#161616", "#525252", "#ffffff", "#0f62fe"],
  fontSizes: [12, 14, 16, 20],
  lineHeights: [1.5, "20px"],
  fontWeights: [400, 600],
});
await expect(page).toHold("tokens", { fromRoot: true });
```

## Gestalt

### Alignment

Gestalt continuity: edges that line up read as one group,
and an edge a pixel off reads as a mistake.
Source: the Gestalt law of good continuation (Wertheimer, 1923).

`toHold("aligned", { edge, ink, tolerance })` holds the elements to one
edge, within `tolerance` (default 0.5 CSS px).
The reference is the value most of them share,
so the outlier is the one named.

| `edge`                                  | Measures                                                       |
| --------------------------------------- | -------------------------------------------------------------- |
| `inline-start`, `inline-end`            | the start or end, in each element's direction                  |
| `top`, `bottom`, `center-x`, `center-y` | the box, or the ink                                            |
| `baseline`                              | the first line's text baseline; an input's value               |
| `cap-center`                            | the middle of the first line's cap height, or an icon's center |

`ink: true` measures the visible text and icons,
`ink: false` the border box.
Unset, inline edges measure the text of an element with its own text,
so a padded heading and an indented one line up by what a reader sees.

```ts
await expect(page.locator("form label")).toHold("aligned", {
  edge: "inline-start",
});
await expect([field, label]).toHold("aligned", { edge: "baseline" });
```

### Near misses

`aligned` holds the elements you name;
`nearly` finds the ones nobody named.
Source: the Gestalt law of good continuation (Wertheimer, 1923).

`toHold("nearly")` reads every row and column of three or more items
and names an item 1 to 6 px off the edge its neighbors share
(`almost aligned`), or set 1 to 6 px closer
or further than they are (`almost even`).
More than half of the items must agree,
so two against two is no finding, and a bigger difference reads as
a choice.
Items that share any edge, middle or baseline pass,
gaps compare only between elements of one tag,
and tables and wrapped rows are left out.

```ts
await expect(page).toHold("nearly");
```

### Icons and labels

Gestalt proximity: an icon on its label's line and middle reads as part
of it.
Source: the Gestalt law of proximity (Wertheimer, 1923).

`toHold("icons")` reads each `svg` and `img` up to 32 px a side.
Beside text, it centers on the capitals, the line, the whole label,
or the control that holds both, within 1.5 px, else it is `off center`.
Alone in a button or a link, it centers on that.
An inline icon that dropped to a line of its own is `wrapped away`,
one drawn by `::before` or `::after` included;
a drawn icon's middle isn't measured, since no browser gives its box.
An icon set above its label, as a block or a flex item, passes.

```ts
await expect(page.getByRole("toolbar")).toHold("icons");
```

### Proximity

Gestalt proximity: what sits close reads as one group,
so groups need more space between them than inside them.
Source: the Gestalt law of proximity (Wertheimer, 1923).

`toHold("proximity", { items, ratio })` takes the groups,
one per element its scope matches, and holds each group at least twice
as far from its nearest group as the widest gap inside
either (`groups too close`).
`ratio` sets that multiple (default 2),
so a guideline that holds groups three times apart,
or a migration that holds them only apart, needs no fork.
`items` selects the items in a group; by default its children.
Gaps are measured between what a reader sees:
the text by its line rects, icons by their svg boxes, and pictures,
not padded boxes.
The gap inside a group is each item's gap to its nearest neighbor,
so a long list doesn't count its two ends as a gap.

```ts
await expect(page.locator("form fieldset")).toHold("proximity", {
  items: ".field",
});
```

### Rhythm

Gestalt similarity: rows at one pitch read as one list,
and space on one scale repeats.
Source: the Gestalt law of similarity (Wertheimer, 1923).

`toHold("pitch", { grid, skip, tolerance })` holds consecutive rows to
one top-to-top pitch, a multiple of `grid` (default 4 px).
Rows matching `skip` are left out, and
so are frozen rows (`position: sticky` or `fixed`),
rows under `aria-hidden`, and rows with no text, icon or control,
such as a virtual list's spacer or a selection overlay.

```ts
await expect(grid.locator("[role=row]")).toHold("pitch", {
  skip: ".group-header",
});
```

`toHold("spacing", { scale })` holds every padding, margin,
row gap and column gap to the scale
(default 0, 2, 4, 8, 12, 16, 24, 32, 40, 48, 64, 80, 96 px),
or a pixel off a step, as a 1 px border is often taken back from the
padding beside it (`off scale`).
It reads computed values, so an `auto` margin,
a `normal` gap and a percentage are left alone.
Browser defaults count: a heading's `0.83em` margin is off a 4 px scale.

```ts
await expect(page.locator("main")).toHold("spacing", {
  scale: [0, 4, 8, 16, 24, 32, 48],
});
```

### Common region

Gestalt common region: a box groups what it holds,
and a box inside a box on the same layer groups nothing new.
Source: the Gestalt law of common region (Palmer, 1992).

`toHold("borders")` fails when a box with an edge sits inside another on
the same background (`nested edge`).
An edge is a border on all four sides (form controls aside), an outline,
or a box-shadow ring with no offset or blur.
A focus ring doesn't count, nor does an inner edge that paints on the
outer one's line, or one that hangs outside the box,
as an open menu does.
Run it under forced colors too, which repaint a transparent outline.

```ts
await expect(page.locator(".card")).toHold("borders");
```

## Legibility

### Text that fits

WCAG 1.4.4 Resize text and 1.3.1 Info and relationships:
text cut off or spilling past its box can't be read,
and cut text needs its full value within reach.
Sources:
[Resize text](https://www.w3.org/WAI/WCAG22/Understanding/resize-text),
[Info and relationships](https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships).

`toHold("fits", { tolerance })` fails on text that overflows its box
(`overflows box`) or is cut by a clipping ancestor (`cut by ancestor`).
Text an ellipsis truncates on purpose passes when its full value is in a
`title`, an `aria-label`, or text an `aria-describedby` points to,
and when the ellipsis doesn't stop inside a number,
date or time (`cuts a number`).
Truncated text with no full value at rest is hovered,
so a `title` set on hover or a tooltip opened into a portal counts;
without one it fails (`no full text`).
The pointer ends in the bottom-right corner.

```ts
await expect(page.getByRole("table")).toHold("fits");
```

### Readable text

WCAG 1.4.8 Visual presentation: small text strains the eye,
and a line longer than 80 characters loses the reader at each return.
Source:
[Visual presentation](https://www.w3.org/WAI/WCAG22/Understanding/visual-presentation).

`toHold("readable", { minPx, maxLineChars })` fails on rendered text
under `minPx` (default 12 px, `small text`),
and on prose whose widest line holds more than `maxLineChars`
(default 80) average characters (`long lines`).
Prose is a `p`, `li` or `dd`, or a block whose own text runs to three
lines or more.
An average character is the width of a sentence of letters,
spaces and digits in the block's own font,
measured with canvas `measureText`, divided by its length.
`maxLineChars: 0` turns the line length off.

```ts
await expect(page.locator("article")).toHold("readable");
```

### Tabular figures

Tabular figures: digits of one width line up by place value down a
column, and a number that changes in place, a timer or a counter,
keeps its width instead of jittering as it ticks.
Sources: The Elements of Typographic Style
(Bringhurst, 1992),
[Alternate figures](https://practicaltypography.com/alternate-figures.html).

`toHold("tabular", { include })` reads the numbers that line up
or change in place: a table cell
(`td`, `th`, a `cell` or `gridcell` role) or a `status` whose text is a
number, as digits with separators and a sign, a currency or unit sign,
or a percent (`$1,204.50`, `−12.5%`, `4.2 GB`),
and a `timer` role or an `<output>` with a digit in it.
`include` adds what its selector, or each of a list, names.
Each fails when its font draws the ten digits at different widths,
measured with canvas `measureText` in its computed font,
and neither `font-variant-numeric: tabular-nums` nor
`font-feature-settings: "tnum"` is set (`proportional digits`),
naming its narrowest and widest digit.
A monospace font, or one whose digits share a width already,
passes as it is.
The rule reads the setting, not the glyphs:
a font with no `tnum` feature passes under `tabular-nums`,
though its digits still differ.

```ts
await expect(page.getByRole("table")).toHold("tabular");
```

```text
✗ 1 of 2 numbers without tabular figures

  td:nth-of-type(2): "$1,204.50" at 16px draws its digits 6.51px (1) to 10.34px (4) wide, without tabular-nums

  digits of one width line up by place value down a column, and a number that changes in place keeps its width
  Legibility (tabular figures)
```

### Whole words

Source: The Elements of Typographic Style (Bringhurst, 1992).

`toHold("breaks")` fails on a word, a number or a code split over two
lines (`breaks a word`), as `INV-` over `1042`,
and on a button's label of up to 32 characters that takes more than
one (`label wraps`).
Tokens over 24 characters, such as an address, have to break somewhere,
so they pass, as do code elements, hyphenated text,
scripts written without spaces, a sentence's `right-to-left`,
and a button in a column header.

```ts
await expect(page.getByRole("table")).toHold("breaks");
```

### Text over text

WCAG 1.4.12 Text spacing: no content is lost when text takes more room.
Source:
[Text spacing](https://www.w3.org/WAI/WCAG22/Understanding/text-spacing).

`toHold("collide")` fails when the letters of two texts,
from the top of the capitals to the baseline,
are drawn over each other (`text over text`).
It compares text within one layer, so a menu,
a dialog or a sticky header may cover the page,
and it skips text scrolled out of its box.

```ts
await expect(page).toHold("collide");
```

## Robustness

Real content is longer, larger and narrower than a mock:
a translation runs longer, a reader zooms text to 200%,
and a pane is dragged narrow.
The [sweep axes](#sweeps) put a page through each, and these rules,
with the legibility ones, find what breaks.

### Reflow

WCAG 1.4.10 Reflow: content reflows to the window,
down to 320 CSS px wide, without a sideways scroll.
Source: [Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow).

`toHold("overflow", { vertical })` fails when the page scrolls sideways
(`scrolls sideways`), naming up to five elements
where the overflow starts (`widens page`).
`vertical: true` fails a page taller than the window
too (`scrolls down`).

```ts
await page.setViewportSize({ width: 320, height: 720 });
await expect(page).toHold("overflow");
```

### Clarity

No accidental affordances: a scrollbar that scrolls a few pixels
promises content that isn't there.
Source: signifiers (Norman, The Design of Everyday Things, 2013).

`toHold("scroll", { maxPx })` fails on an element with `overflow` `auto`
or `scroll`, or the page, that scrolls at least 0.5
and at most `maxPx` (default 4) CSS px on an axis
(`stray scroll y`, `stray scroll x`):
a box a rounded line height or a fractional border made a pixel
too tall.

```ts
await expect(page).toHold("scroll");
```

## Operability

### Nothing covers a control

Operability, with WCAG 2.5.8 and Fitts's law:
a click lands on what covers a control, not on the control it shows.
Sources:
[Target size (minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum),
Fitts's law (Fitts, 1954).

`toHold("clickable")` hit-tests each control with `elementFromPoint` at
its center and halfway from the center to each edge,
so a rounded corner is never taken for a cover.
Each point must hit the control, something inside it,
or a label that activates it; otherwise it fails naming the cover,
the points it covers and the overlap (`covered`).
A control is a link, a button, a form field, a `[role=button]`,
anything with a `tabindex`, and an element the scope names itself
when it holds no control.
Controls with no area, `inert`, disabled,
or `pointer-events: none` are skipped.
A control out of the window is scrolled to the middle of it for the
test, and every scroller goes back where it was.

```ts
await expect(page).toHold("clickable");
```

### Target size

WCAG 2.5.8 Target size (minimum), with Fitts's law:
a small target beside another is slow to hit,
and a miss lands on its neighbor.
Source:
[Target size (minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum).

`toHold("target", { min })` fails on a target under `min` (default 24)
CSS px wide or tall whose `min`-wide circle, centered on it,
meets another target or the circle of another small one
(`small target`), as WCAG 2.5.8's spacing exception allows.
An inline link in a sentence is exempt.

```ts
await expect(page.getByRole("toolbar")).toHold("target");
```

### Touch

WCAG 1.4.13 Content on Hover or Focus:
a control that only appears while its container is hovered has no tap
target on touch and no stop on keyboard (`hover-only control`).
Source:
[Content on hover or focus](https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus).

`toHold("touch")` forces hover on each hidden control's ancestors
(Chromium, through DevTools) and fails the ones only that hover shows.
A control that also shows when focused passes,
because a tap and Tab both focus it.
A control that never shows on hover at all is left alone.
It hovers every hidden control's ancestors at once,
then probes alone each control that shows,
so one that another element's hover hides isn't found.
`max` caps how many hidden controls it takes,
and the message says how many the cap left unchecked.

```ts
await expect(page).toHold("touch");
```

### Focus visible

WCAG 2.4.7 Focus visible, 1.4.11 Non-text contrast
and 2.4.11 Focus not obscured: a keyboard user finds focus only by its
change, only where nothing covers it, and one ring at a time.
Sources:
[Focus visible](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible),
[Non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast),
[Focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum).

`toHold("focus", { max })` tabs through the scope's focusable elements,
all of them or the first `max`, as a keyboard user does:
the first is focused, then Shift+Tab and Tab bring focus back to it from
the keyboard.
A `max` that cuts the list is named in the message,
with how many stops it left unchecked.
WebKit, as Safari does, tabs only to fields,
so where Tab doesn't reach a button it uses Alt+Tab.
Each stop's outline, box-shadow, borders and background focused are
compared with the same element at rest,
and so are those of each part that can draw its ring:
its `::before` and `::after`, each wrapper up to the first that holds
another Tab stop (a `:focus-within` frame), and its children (up to 20).
A wrapper past that, up to the fourth, is a frame:
its ring counts unless another stop it holds (up to 3) lights it too
and shows no ring of its own.
A tag field's frame, lit by its input alone, counts,
and so does a search field's, lit also by a clear button with its own
ring; a frame around two buttons without rings marks neither.
The strongest change counts: the change must reach 3:1 WCAG contrast
between the new color and what those pixels showed before
(`faint focus`), or there is none (`no focus change`).
The browser's own `auto` ring always shows.
Every box-shadow layer is judged, because a double ring can carry its
contrast in a later layer.
An SVG icon's fill, or its stroke when unfilled, counts as well,
so an arrow that turns blue on focus, or an icon swapped for a blue one,
shows focus.
A stop whose every point is covered fails too (`focus covered`).
While a modal dialog is open
(`aria-modal="true"` or a `<dialog>` opened with `showModal()`),
only the stops inside the last one count, since Tab can't leave it:
a page behind it is out of reach, not hidden.
Focus is blurred when it's done.

```ts
await expect(page.getByRole("navigation")).toHold("focus");
```

`toHold("ring", { skip })` holds each element in scope to at most one
ring (`rings`, then a `ring` per element).
A ring is an outline wider than the element's resting edge,
or an outline or border in `Highlight`; a field's resting edge is 2 px,
any other's 1 px.
An element and its `::before` and `::after` count as one ring.
`skip` leaves out child components the scope doesn't own.
To check one selection shown in two panes, pass both panes:
each is counted on its own.
It is meant for forced colors, where rings paint in system colors.

```ts
await page.emulateMedia({ forcedColors: "active" });
await expect(page.getByRole("tablist")).toHold("ring");
```

### Meaningful sequence

WCAG 2.4.3 Focus order and 1.3.2 Meaningful sequence:
Tab that jumps around the screen loses a keyboard user.
Sources:
[Focus order](https://www.w3.org/WAI/WCAG22/Understanding/focus-order),
[Meaningful sequence](https://www.w3.org/WAI/WCAG22/Understanding/meaningful-sequence).

`toHold("order", { max })` tabs through the scope as the `focus` rule
does and holds each stop to come after the last in reading order:
below it, or on its row and further along in its
direction (`out of order`).
Two stops share a row when their boxes overlap by more than half a line,
or half the shorter box.
A layout of columns reads down one before the next,
so this rule is opt-in, and no sweep runs it unless asked.

```ts
await expect(page.locator("form")).toHold("order");
```

### Modal dialogs

Keyboard and focus management in modal dialogs,
as the WAI-ARIA Authoring Practices set it,
with WCAG 2.4.3 Focus order and 2.1.2 No keyboard trap:
a dialog that leaves focus behind it, lets Tab wander out,
can't be closed from the keyboard, or drops focus when it closes strands
a keyboard or screen reader user on a page they can't see.
Sources:
[Dialog (Modal) Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/),
[Focus order](https://www.w3.org/WAI/WCAG22/Understanding/focus-order),
[No keyboard trap](https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap).

`toHold("dialog", { close, scrollLock, timeoutMs })` holds the trigger
that opens a dialog, a locator for one element,
to the dialog's whole round trip.
It focuses the trigger and presses Enter, as a keyboard user opens it,
rather than clicking, since WebKit on macOS doesn't focus a clicked
button, and a page that gives focus back to whatever had it would
then behave differently there.
A trigger that takes no focus fails, since a keyboard can't open it.
Each step waits a frame at a time, for `timeoutMs` (default 1,000) at
most, and never sleeps:

1. A `role="dialog"`, a `role="alertdialog"` or an open `<dialog>` that
   wasn't shown before must show (`no dialog`, naming the trigger).
   Of several, the outermost last in the document counts.
2. Focus must move inside it, through open shadow
   roots (`focus not moved`).
3. Tab, as many times as it holds Tab stops plus one,
   then Shift+Tab as many, from where focus landed,
   must keep focus inside
   (`focus escapes`, naming the press and where focus went).
   Focus that leaves for the browser's own controls,
   as a native modal `<dialog>` lets it, counts as staying.
   WebKit tabs only to fields, so where Tab doesn't reach the trigger it
   uses Alt+Tab, as `focus` does.
4. The controls behind it, up to 50, must each be `inert`,
   under `aria-hidden="true"`, or outside a `<dialog>` opened with
   `showModal()` (`background reachable`, naming the first three).
5. With `scrollLock: true`, a wheel over the page outside the dialog
   must not scroll the document (`scroll not locked`);
   the page goes back where it was.
   A page too short to scroll holds.
6. Escape, pressed with focus inside it,
   or a click on the `close` selector,
   looked for inside the dialog first, must close it (`not closed`).
7. Focus must come back to the trigger, or, when the trigger is gone,
   land on an element in the page rather than the page itself
   (`focus not returned`, naming the trigger).

A pass counts the checks that ran.
The rule takes a locator, never the page;
a page, several locators or a locator that matches several elements is
called wrong.
It is opt-in: `plautus check` runs it only from a config entry with the
trigger's `selector`, and no sweep runs it unless asked.
Only the document's scroll is held, so a page that scrolls an inner pane
instead isn't checked there, and a dialog inside a frame isn't found.

```ts
await expect(page.getByRole("button", { name: "Delete" })).toHold("dialog", {
  close: ".bx--modal-close",
  scrollLock: true,
});
```

```text
✗ 1 of 6 dialog checks failed

  div#dialog: Shift+Tab 1 of 3 took focus out of it, to button#delete

  a dialog that loses focus, lets Tab out, or won't close from the keyboard strands a keyboard user
  Operability (keyboard and focus management in modal dialogs)
```

## Stability

Nothing moves under the user: a box that moves on hover,
focus or press moves what the pointer aims at,
and content that moves once shown loses the reader's place.
Source: [Cumulative Layout Shift](https://web.dev/articles/cls).

`toHold("states", { states })` forces each state
(default `hover`, `focus` and `active`; also `focus-visible` and
`focus-within`) on each control in scope through DevTools'
`CSS.forcePseudoState`, ends any transition it starts,
and compares the control's box and its siblings' with their boxes at
rest (`moves on hover`).
Forcing a state needs Chromium; elsewhere the matcher says so.

```ts
await expect(page.getByRole("button")).toHold("states");
```

`toHold("still", { ms })` waits for the page to settle,
reads every `[data-plautus]` node's box in scope,
or every element's when there is none, waits `ms` (default 300),
and reads them again: anything that moved more than the tolerance
fails (`moves`).
An infinite animation counts, since it moves.

```ts
await expect(page.locator("main")).toHold("still");
```

`still` holds a page at rest; `shift` holds what moves while it loads
or after an action, which no one asked to move.
Sources: [Cumulative Layout Shift](https://web.dev/articles/cls),
[WCAG 3.2 Predictable](https://www.w3.org/WAI/WCAG22/Understanding/predictable).
`toHold("shift", { maxShift })` reads the page's `layout-shift` entries,
buffered, so those from before the call count,
from the navigation or from the last `shift` hold on the same document,
and scores them as Core Web Vitals scores layout shift:
a shift within 500 ms of a click, tap or key press is left out,
since the user asked for it, and the rest fall into session windows of
at most 5 s with gaps under 1 s, the largest window's sum the score.
It waits first until two frames pass with no new shift,
for about 2 s of frames at most.
Past `maxShift` (default 0.1, Core Web Vitals' "good") it fails,
naming the score and the window (`layout shift`),
and up to five elements that moved furthest in it, with how far,
from where to where (`shifted`).
It holds the page, not a locator, since a shift scores the viewport,
and it runs before the other rules in one call,
whose probes move things.
WebKit has no Layout Instability API,
so there it fails saying it can't measure.

```ts
await expect(page).toHold("shift");
await page.getByRole("button", { name: "Load more" }).click();
await page.getByRole("listitem").nth(20).waitFor();
await expect(page).toHold("shift");
```

```text
✗ Layout shift 0.2129 past 0.1

  page: layout shift 0.2129 past 0.1, its largest window 2 shifts from 6 ms to 7 ms after navigation, moving 1 element
  p[data-testid="shift-text"]: moved 320px down, from (16px, 16px) to (16px, 336px)

  content that jumps as the page loads or after an action moves what the reader was about to read or click
  Stability (CLS, WCAG 3.2)
```

`toHold("motion")` names what still animates while reduced motion is
requested: emulate the setting first
(`page.emulateMedia({ reducedMotion: "reduce" })`, or the `calm` sweep
token), and every visible element whose animation still runs fails
(`animates under reduced motion`), while one your stylesheet gates on
the setting passes.
Without the setting requested, the rule measures nothing.
Source:
[WCAG 2.3.3 Animation from Interactions](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions).

```ts
await page.emulateMedia({ reducedMotion: "reduce" });
await expect(page).toHold("motion");
```

## Feedback

A person waiting on the network sees the page is working:
past a tenth of a second a response stops feeling instant,
and a page that shows nothing looks broken, so people click again.
Sources:
[Response Times: The 3 Important Limits](https://www.nngroup.com/articles/response-times-3-important-limits/)
(Nielsen, 1993),
[WCAG 4.1.3 Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages).

`toHold("feedback", { within, include })` holds each fetch
and XMLHttpRequest the page sent since `watch(page)`,
or since the last `feedback` hold.
It waits a frame at a time until none is in flight, for 10 s at most,
and holds one still running then as it stands.
A request that ran at least `within` ms (default 100) fails
unless the page showed it was busy within `within` ms of its start:
a shown element with `aria-busy="true"`,
a `role="progressbar"` or a `<progress>`,
or a shown `role="status"` or `aria-live` region whose text changed
while it ran.
It fails naming the request's path and method, how long it ran,
and that nothing showed busy (`no busy state`),
or how late busy showed (`late busy state`).
The page times it all itself, from a script `watch` adds,
which reads the indicators when a request starts and on each mutation,
so a slow test process can't move the numbers.
`include` takes a URL glob or several, as `/api/*`,
where `*` stays within a path segment and `**` crosses them,
and a glob that starts with `/` matches that path on any origin.
A page that sent nothing holds.
It holds the page, not a locator.

Locally a request ends before anyone would wait on it,
so sweep the page under the `slow` [token](#sweeps),
which tracks requests itself, with `open`, so the page loads,
and sends its requests, under it.
A test outside a sweep awaits [`watch(page)`](watch.md#what-it-arms)
before the first `goto`, and slows the network its own way,
as a `page.route` that waits before it answers.
An indicator that shows before the request counts too,
and one inside a shadow root or a frame isn't seen.
Under statius's clock, await `watch` before `freeze`,
so its times come from the real clock.

```ts
import { sweep, watch } from "plautus";

await sweep(page, {
  rules: ["feedback"],
  variants: ["slow"],
  open: (page) => page.goto("/orders"),
});

await watch(page);
await page.goto("/orders");
await page.getByRole("button", { name: "Load" }).click();
await expect(page).toHold("feedback");
```

```text
✗ 1 of 1 request showed no busy state within 100 ms

  /api/data: GET ran 2,004 ms, and nothing showed the page was busy

  past a tenth of a second a wait stops feeling instant, and a page that shows nothing looks broken
  Feedback (response time limits, WCAG 4.1.3)
```

## Fidelity

An image at its own pixels: an upscaled image blurs,
a stretched one distorts, and an oversized one costs bytes nobody sees.
Source:
[Serve responsive images](https://web.dev/articles/serve-responsive-images).

`toHold("images")` reads each loaded bitmap `img`,
a `picture`'s included, and its `object-fit`.
It fails one drawn larger than its pixels over the device pixel ratio
(`upscaled`), one whose box differs from its own aspect by more than 1%
under `object-fit: fill` (`stretched`),
and one with more than twice the pixels its drawn size
needs (`oversized`).
A `srcset` density is read from the source's own pixels;
an SVG is sharp at any size.

```ts
await expect(page).toHold("images");
```

## Browsers

The rules run on Chromium and WebKit, the browsers statius launches.

| Rules                | Chromium | WebKit                                                                             |
| -------------------- | -------- | ---------------------------------------------------------------------------------- |
| every rule not below | yes      | yes                                                                                |
| `focus`, `order`     | yes      | yes: Tab, then Alt+Tab where Tab skips a control, since WebKit tabs only to fields |
| `states`, `touch`    | yes      | no: they force states through DevTools, and fail saying so                         |
| `shift`              | yes      | no: WebKit has no Layout Instability API, and it fails saying so                   |

A sweep's baseline is per browser, and its axes are tested on Chromium;
`nofonts`, `scrollbars`, `print`, `cjk`, `emoji`, `bidi`, `slow`,
`offline` and `fail=` on WebKit too.

## Shadow trees and frames

Rules measure the composed tree: open shadow roots
and same-origin frames are walked like light DOM.
A finding inside a shadow tree names its host step with a `::shadow`
suffix, and one inside a frame prefixes the frame element's path with
`>>`, so `kind` and `path` stay stable and say where the element lives.
A closed shadow root and a cross-origin frame can't be read from the
page, and their content is skipped rather than guessed at.
Stepped rules (`focus`, `order`, `states`) drive the top document
and its shadow trees; frame content is measured by the resting rules.

## Hidden on purpose

No rule checks content hidden on purpose:
anything under `clip` or `clip-path`, a box with no area in view,
and what the `hidden` selectors match, by default `[hidden]`,
`.sr-only` and `.visually-hidden`.
`configure` sets them once for a suite, with the other defaults;
a matcher's own options win over it.

```ts
import { configure } from "plautus";

configure({
  hidden: [".bx--visually-hidden", ".bx--tooltip--hidden .bx--assistive-text"],
  tooltips: '[role="tooltip"], .bx--tooltip-portal__content',
  unstableIds: /(^|-)(ccs|ctag)-/,
});
```

| Option            | Default                                    | Does                                    |
| ----------------- | ------------------------------------------ | --------------------------------------- |
| `hidden`          | `[hidden]`, `.sr-only`, `.visually-hidden` | content no rule checks                  |
| `tolerance`       | 0.5                                        | CSS px a measure may miss by            |
| `unstableIds`     | React's `useId` shapes                     | generated ids a path steps past         |
| `unstableClasses` | `svelte-` classes                          | hashed classes a path leaves out        |
| `tooltips`        | `[role="tooltip"]`                         | where a hover may show full text        |
| `tooltipTriggers` | none                                       | elements whose tooltip holds their text |
| `hoverTimeoutMs`  | 1,500                                      | how long a hover waits for full text    |
| `hoverBudgetMs`   | 10,000                                     | total hover-probe time per batch        |

## Sweeps

`sweep(page, { rules, variants })` runs the page-wide rules under each
variant and holds the findings to a baseline named after the running
test, as `toMatchBaseline` names one ([names](baselines.md#names)),
or `name` when given, stored beside the test as
[baselines](baselines.md) are,
in `__plautus__/<test file>/<name>.<browser>.sweep.json`.
Pass `name` outside a test, and for a second sweep in one test,
which otherwise throw before the page is touched.
The first run writes it, outside `CI`.
After that a finding it doesn't list fails,
and so does a listed one the page doesn't show,
so a fixed problem can't come back unseen.
`PLAUTUS_UPDATE=1` rewrites only the entries that moved,
keeping the rest as they were.

```ts
import { sweep } from "plautus";

await sweep(page, {
  variants: [1280, 320, "1280 forced", "1280 pseudo", "1280 zoom"],
  open: (page) => page.goto("/checkout"),
});
```

A variant is written in the same tokens as `plautus check --sweep`,
several to a string:

| Token                | Sets                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `320`, or a number   | the window's width in px                                                                                                                     |
| `1280x400`           | the window's width and height in px, for a short screen where a dialog's buttons fall below the fold                                         |
| `forced`             | forced colors, as Windows high contrast paints                                                                                               |
| `dark`, `light`      | the color scheme                                                                                                                             |
| `rtl`, `ltr`         | the root's direction                                                                                                                         |
| `pseudo`             | each text node, placeholder and button label accented, padded by 0.4 of its length and bracketed, as a translation runs longer, seeded alike |
| `cjk`                | each text's letters as full-width Chinese, Japanese and Korean characters, about as many, with no spaces, so lines break between any two     |
| `emoji`              | an emoji after each text, a ZWJ sequence and a flag in turn, which draw taller than the line's text and can grow or overflow its box         |
| `bidi`               | a Hebrew or Arabic run with a number in parentheses after each text's first word, so reordering and mirrored punctuation show                |
| `spacing`            | WCAG 1.4.12's line height 1.5, paragraph spacing 2em, letter spacing 0.12em and word spacing 0.16em                                          |
| `zoom`, `zoom=1.5`   | WCAG 1.4.4's root font size times 2, or the factor given                                                                                     |
| `calm`               | reduced motion                                                                                                                               |
| `nofonts`            | each element's font stack without its web fonts, as when they fail to load; a `::before` or `::after` naming one itself keeps it             |
| `scrollbars`         | classic 15 px scrollbars, as Windows and Linux draw them, on each box that scrolls; on the window too in WebKit, not in Chromium             |
| `print`              | print media, as a page prints or saves to PDF                                                                                                |
| `coarse`             | a touch screen's `(pointer: coarse)` and `(hover: none)`, through DevTools, so Chromium only; elsewhere it fails saying so                   |
| `slow`               | every request, the document's too, answered 2,000 ms late, as DevTools' Slow 3G preset adds, through a route on the page                    |
| `offline`            | the browser offline once the page opened, so `navigator.onLine` is false, the `offline` event fires and requests fail                        |
| `fail=/api/*`        | the requests whose URL matches the glob answered 500 at once, so the page shows its error state; named `fail-api`                            |
| `default`            | nothing: the page as it opens                                                                                                                |

A variant is named by its settings, as `1280-forced` or `1280-zoom-200`.
Where a token can't say it, a variant takes objects:
`{ container: "#pane", width: 200 }` sets the width of what the selector
names, as a container query or a dragged pane sees it,
and `{ axes: [1280, …], name, rules }` names the variant or its rules.
An axis of your own is `{ axis, name, rules, apply, reset }`.
An unknown token fails before the page is touched, with the nearest one,
and so does a variant that sets one axis twice.
`pseudo`, `cjk`, `emoji` and `bidi` rewrite the same text,
so they share one axis and a variant takes one of them;
code, form values and text with no letter in it, such as a number,
keep their own.
`slow`, `offline` and `fail=<glob>` share a network axis the same way.
Each tracks requests for `feedback`,
and its reset takes its route off or the browser back online;
the tracking stays.
`slow` and `fail=` set a route ahead of the page's own,
so a route a test set before it isn't reached while it holds.
`fail=` takes no space in its glob, and an empty one fails.

Each axis lists the rules it can change,
and a variant reruns a rule only when it sets one of those axes
differently from every variant that ran the rule before:
above, `1280-forced` reruns nested edges, rings and tokens,
not overflow or text fit.
A variant's `rules` lists them outright,
and runs them there even when the sweep's `rules` leaves them out.
Every axis's reset puts the page back as it found it: text, attributes,
styles and scroll.
`open` loads the page again after the axes are set,
so a component that measures itself on mount sees the variant.

`cases` checks one page under every combination of its query params,
as a component's props pick how it looks:

```ts
await sweep(page, {
  variants: [1280, 320],
  cases: { kind: ["primary", "secondary"], size: ["sm", "lg"] },
});
```

That is 4 cases, from `kind=primary,size=sm` to
`kind=secondary,size=lg`, the first param's values changing slowest,
and each runs every variant.
Without `open`, a case's params are set on the page's URL,
beside the ones it has, and the page loaded once a case; after the last,
the sweep loads the page's own URL again.
A page with no URL to set them on, such as `about:blank`,
fails before work.
`open` gets each case instead, typed by the values listed,
as
``open: (page, { kind, size }) => page.goto(`/button/${kind}/${size}`)``.
Each case is another page, so it reruns every rule.
A finding's name leads with its case,
as `kind=secondary,size=lg | 320 | overflow | widens page | button`,
so one baseline holds every case, and a finding that moves to another
case fails under both.
A value is written as a URL writes it, so a comma in one reads `%2C`.
A sweep without `cases` names its findings without one.
Cases fail before the page is touched when they name no param,
a name isn't letters, digits, `.`, `_` or `-`,
a list is empty or lists a value twice, a value isn't a string,
a finite number or a boolean, or they make more than 256 cases.

The rules default to `overflow`, `borders`, `fits`, `ring`, `clickable`,
`target`, `readable`, `scroll`, `images` and `motion`;
`ring` counts each composite widget (a listbox, grid, tablist or menu)
on its own.
`tokens`, `spacing`, `tabular`, `icons`, `breaks`, `collide`, `nearly`,
`shift`, `feedback`, `focus`, `touch`, `states`,
`still` and `order` run when listed,
in the sweep's `rules` or a variant's,
`tokens` with its tokens in the rule's `options`,
as `{ rule: "tokens", options: { colors } }`.
Those that drive the page between reads
(`focus`, `touch`, `states`, `still`, `order`, `feedback`) run after the
rest, whatever the listed order, so a menu one leaves open can't change
what the others find.
`touch` goes first of these, since Tab mounts what a field opens on
focus, such as a calendar, whose hidden days `touch` would then probe.
`shift` runs before all of them, once: no token lists it,
since a setting applied to a settled page moves the page itself,
and it waits for the first variant that sets nothing after the
page opens.
`ignore` leaves out findings that come and go, each with a reason;
its `variant`, `kind` and `path` each take a string to equal
or a `RegExp` to find in the finding's,
as `{ rule: "focus", path: /edit-in-place__input/, reason }`.
An entry is `{ case, variant, rule, kind, path, message }`,
`case` only in a sweep with `cases`, named by all but the message,
which is kept for the reader.
`ignore` takes a `case` too.

## Related

- [API](api.md)
- [Layout checks](layout.md)
- [Baselines on disk](baselines.md)
- [Accessibility](a11y.md)
