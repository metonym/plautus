# Layout checks

A layout check reads every `[data-parity]` node's box
and computed styles and holds them to a hash, a snapshot or a baseline,
so a design-token change fails naming the node and what it did.

`readLayout(page)` collects every `[data-parity]` node's rect
and curated computed styles in one evaluate,
then hashes them with SHA-256.
The hash is stable across runs and catches spacing
or color token drift without decoding any PNG.

```ts
import { hashLayoutSnapshot, readLayout } from "plautus";

const read = await readLayout(page);
read.hash; // hex names the layout
read.measuredMs; // ms from evaluate to hash
read.nodes.length; // [data-parity] nodes read
```

`hashLayoutSnapshot(snapshot)` hashes a snapshot without a page,
so a test can compare two layouts headlessly:

```ts
import { compareLayoutSnapshots, hashLayoutSnapshot } from "plautus";

hashLayoutSnapshot(before); // same hex when nothing moved
compareLayoutSnapshots(after, before).differingNodes; // ["card"]
```

`toMatchLayoutHash` holds a page, snapshot, or hash to an expected hash,
snapshot, or `{ name }` baseline, failing with the nodes that changed:

```ts
parityExpect(page).toMatchLayoutHash(expectedHash);
parityExpect(afterSnapshot).toMatchLayoutHash(beforeSnapshot);
parityExpect(page).toMatchLayoutHash({ name: "home" }, { tolerancePx: 1 });
```

Against a snapshot, inline or stored, the compare runs node by node:
each rect's x, y, width, and height within `tolerancePx`
(default `LAYOUT_TOLERANCE_PX`, 0.5 CSS px),
so subpixel rounding across machines passes,
and each curated style exactly.
The message says what each node did, one change a line:

```text
✗ 2 of 2 nodes changed

  card    border-radius 8 → 6 px
  header  moved 1 px right
```

A page with no `[data-parity]` node fails,
since an empty layout would hold to an empty one.

`compareLayoutSnapshots` returns the same list as `differences`.
A hash is one digest, so it compares exactly and can't name a node;
its failure says so and points at a snapshot.

The curated styles are color, background, border color, width,
style and radius, box shadow, padding, margin, size, display, position,
flex, gap, font family, size, weight and line height, letter spacing,
opacity, visibility, and transform (`LAYOUT_HASH_PROPERTIES`).

A spacing token that pads from 16px to 24px moves the rect
and the padding styles, so its hash moves.
A color token that changes `backgroundColor`
or `color` moves the curated style, so its hash moves too, as a radius,
shadow, or font token does.
Both are caught in one evaluate and one hash,
timed by the readback and printed by the suites:
the unit suite prints each drift in under a millisecond
and versus a PNG decode, and the browser suite prints the live stable
and drifting hashes with their evaluate-to-hash times.

## Related

- [Design rules](rules.md)
- [Baselines on disk](baselines.md)
- [Image comparison](images.md)
