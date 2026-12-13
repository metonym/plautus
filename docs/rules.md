# Design rules

A layout check holds a page to its last accepted layout,
so it catches drift, but not a rule broken from the start.
The design rules hold a page to principles instead: edges that line up,
rows at one pitch, text that fits, one box per group,
no sideways scroll, and one focus ring.
Each rule measures in one evaluate, and a failure names each element by
a short CSS path with the numbers it measured.
The last line of every message names the principle the rule enforces.
The rules started as the layout checks of carbon-components-svelte.

```ts
import { ruleMatchers } from "plautus";
import { expect } from "statius";

const rulesExpect = expect.extend(ruleMatchers);
await rulesExpect(page.getByRole("row")).toKeepPitch();
```

```text
✗ 1 of 3 pitches break the rhythm

  tbody > tr:nth-of-type(2): next row 40px below, the first pitch is 32px

  rows at one pitch read as one list; a row off it reads as something else
  Rhythm (Gestalt similarity)
```

A matcher takes a page, a locator, or an array of locators,
and fails when its scope holds nothing to measure,
so a selector that stopped matching can't pass.
`findRuleProblems(scope, rule, options)` runs one rule
and returns its findings instead of failing:
`{ rule, kind, path, message }`, where `kind` and `path` stay the same
across runs and machines.
`RULE_PRINCIPLES` holds each rule's principle, source and reason.

## Alignment

Gestalt continuity: edges that line up read as one group,
and an edge a pixel off reads as a mistake.
Source: the Gestalt law of good continuation (Wertheimer, 1923).

`toBeAligned({ edge, ink, tolerance })` holds the elements to one edge,
within `tolerance` (default 0.5 CSS px).
The reference is the value most of them share,
so the outlier is the one named.

| `edge` | Measures |
| --- | --- |
| `inline-start`, `inline-end` | the start or end, in each element's direction |
| `top`, `bottom`, `center-x`, `center-y` | the box, or the ink |
| `baseline` | the first line's text baseline; an input's value |
| `cap-center` | the middle of the first line's cap height, or an icon's center |

`ink: true` measures the visible text and icons,
`ink: false` the border box.
Unset, inline edges measure the text of an element with its own text,
so a padded heading and an indented one line up by what a reader sees.

```ts
await rulesExpect(page.locator("form label")).toBeAligned({
  edge: "inline-start",
});
await rulesExpect([field, label]).toBeAligned({ edge: "baseline" });
```

## Rhythm

Gestalt similarity: rows at one pitch read as one list.
Source: the Gestalt law of similarity (Wertheimer, 1923).

`toKeepPitch({ grid, skip, tolerance })` holds consecutive rows to one
top-to-top pitch, a multiple of `grid` (default 4 px).
Rows matching `skip` are left out, and
so are frozen rows (`position: sticky` or `fixed`),
rows under `aria-hidden`, and rows with no text, icon or control,
such as a virtual list's spacer or a selection overlay.

```ts
await rulesExpect(grid.locator("[role=row]")).toKeepPitch({
  skip: ".group-header",
});
```

## Legibility

WCAG 1.4.4 Resize text and 1.3.1 Info and relationships:
text cut off or spilling past its box can't be read,
and cut text needs its full value within reach.
Sources:
[Resize text](https://www.w3.org/WAI/WCAG22/Understanding/resize-text),
[Info and relationships](https://www.w3.org/WAI/WCAG22/Understanding/info-and-relationships).

`toFitText({ tolerance })` fails on text that overflows its box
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
await rulesExpect(page.getByRole("table")).toFitText();
```

## Common region

Gestalt common region: a box groups what it holds,
and a box inside a box on the same layer groups nothing new.
Source: the Gestalt law of common region (Palmer, 1992).

`toHaveNoNestedBorders()` fails when a box with an edge sits inside
another on the same background (`nested edge`).
An edge is a border on all four sides (form controls aside), an outline,
or a box-shadow ring with no offset or blur.
A focus ring doesn't count, nor does an inner edge that paints on the
outer one's line, or one that hangs outside the box,
as an open menu does.
Run it under forced colors too, which repaint a transparent outline.

```ts
await rulesExpect(page.locator(".card")).toHaveNoNestedBorders();
```

## Reflow

WCAG 1.4.10 Reflow: content reflows to the window,
down to 320 CSS px wide, without a sideways scroll.
Source: [Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow).

`toHaveNoPageOverflow({ vertical })` fails when the page scrolls
sideways (`scrolls sideways`), naming up to five elements
where the overflow starts (`widens page`).
`vertical: true` fails a page taller than the window
too (`scrolls down`).

```ts
await page.setViewportSize({ width: 320, height: 720 });
await rulesExpect(page).toHaveNoPageOverflow();
```

## Focus visible

WCAG 2.4.7 Focus visible: one ring says where focus or the selection is,
and two say nothing.
Source:
[Focus visible](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible).

`toHaveSingleRing({ skip })` holds each element in scope to at most one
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
await rulesExpect(page.getByRole("tablist")).toHaveSingleRing();
```

## Hidden on purpose

No rule checks content hidden on purpose:
anything under `clip` or `clip-path`, a box with no area in view,
and what the `hidden` selectors match, by default `[hidden]`,
`.sr-only` and `.visually-hidden`.
`setRuleDefaults` sets them once for a suite, with the other defaults;
a matcher's own options win over it.

```ts
import { setRuleDefaults } from "plautus";

setRuleDefaults({
  hidden: [".bx--visually-hidden", ".bx--tooltip--hidden .bx--assistive-text"],
  tooltips: '[role="tooltip"], .bx--tooltip-portal__content',
  unstableIds: /(^|-)(ccs|ctag)-/,
});
```

| Option | Default | Does |
| --- | --- | --- |
| `hidden` | `[hidden]`, `.sr-only`, `.visually-hidden` | content no rule checks |
| `tolerance` | 0.5 | CSS px a measure may miss by |
| `unstableIds` | React's `useId` shapes | generated ids a path steps past |
| `unstableClasses` | `svelte-` classes | hashed classes a path leaves out |
| `tooltips` | `[role="tooltip"]` | where a hover may show full text |
| `tooltipTriggers` | none | elements whose tooltip holds their text |
| `hoverTimeoutMs` | 1,500 | how long a hover waits for full text |

## Sweeps

`sweepRules(page, { name, rules, variants })` runs the page-wide rules
under each variant and holds the findings to a baseline named `name`,
stored beside the test as [baselines](baselines.md) are,
in `__plautus__/<test file>/<name>.<browser>.sweep.json`.
The first run writes it, outside `CI`.
After that a finding it doesn't list fails,
and so does a listed one the page doesn't show,
so a fixed problem can't come back unseen.
`PLAUTUS_UPDATE=1` rewrites only the entries that moved,
keeping the rest as they were.

```ts
import { sweepForcedColors, sweepRules, sweepWidth } from "plautus";

await sweepRules(page, {
  name: "checkout",
  variants: [
    sweepWidth(1280),
    sweepWidth(320),
    { axes: [sweepWidth(1280), sweepForcedColors()] },
  ],
  open: (page) => page.goto("/checkout"),
});
```

A variant is a set of axes: `sweepWidth(px)`, `sweepForcedColors()`,
`sweepColorScheme("dark")`, `sweepDir("rtl")`,
or your own `{ axis, name, rules, apply, reset }`.
Each axis lists the rules it can change,
and a variant reruns a rule only when it sets one of those axes
differently from every variant that ran the rule before:
above, `1280-forced` reruns nested edges and rings,
not overflow or text fit.
A variant's `rules` lists them outright.
`open` loads the page again after the axes are set,
so a component that measures itself on mount sees the variant.

The rules default to `overflow`, `borders`, `fits` and `ring`;
`ring` counts each composite widget (a listbox, grid, tablist or menu)
on its own.
`ignore` leaves out findings that come and go, each with a reason.
An entry is `{ variant, rule, kind, path, message }`,
named by all but the message, which is kept for the reader.

## Related

- [Layout checks](layout.md)
- [Baselines on disk](baselines.md)
- [Accessibility](a11y.md)
