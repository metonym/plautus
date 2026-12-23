# Enforcing design

A rule holds a page to a principle from the first run.
A baseline holds it to the last accepted state.
Enforcement works best in layers: rules first,
because they need nothing stored and fail on a page that was never
right; baselines after, for drift only they can see.
This page is the order to adopt them in.

## 1. Page-wide rules in CI

The page-wide rules need no config and no baseline.
Run them on every route that matters:

```sh
bun add -d plautus statius
bunx statius install chromium
bunx plautus check http://localhost:5173
```

Exit 1 fails the build on any finding.
In CI the same command runs against a preview deployment,
or localhost behind the dev server the workflow starts.
That is the whole gate: nine rules, every finding at once,
each naming its principle.

## 2. Tokens and scales from your design system

Invented values become one-offs.
Derive the sets from the design you already ship:
`fromRoot: true` reads the root's custom properties as tokens,
and explicit sets cover the rest.

```ts
export default {
  baseUrl: "http://localhost:5173",
  urls: ["/", "/checkout"],
  rules: [
    {
      rule: "tokens",
      colors: ["#161616", "#525252", "#ffffff", "#0f62fe"],
      fontSizes: [12, 14, 16, 20],
      fromRoot: true,
    },
    { rule: "spacing", scale: [4, 8, 12, 16, 24, 32] },
  ],
};
```

Pick a spacing scale the design already uses:
measure the gaps on a shipped page and round to its grid,
rather than declaring a scale nobody's components follow.
`plautus why tokens` and `plautus why spacing` print what each rule
holds and why.

`icons`, `breaks`, `collide` and `nearly` need no scope or values:
they find an icon off its label, a code split over two lines,
text over text, and an item a few pixels off its neighbors.
They run when listed, since a page may hold near misses it means;
accept those in a baseline and the next one fails.

```sh
plautus check http://localhost:3000 --rule icons --rule breaks --rule collide --rule nearly
```

## 3. Scoped rules for components

Alignment, pitch, and proximity need a scope:
the elements that are supposed to line up, repeat, or group.
Say them once in the config:

```ts
export default {
  rules: [
    { rule: "aligned", selector: "form label", edge: "inline-start" },
    { rule: "pitch", selector: "tbody tr" },
    { rule: "proximity", selector: ".card" },
  ],
};
```

In tests the same rules are matchers on a locator,
as [design rules](rules.md) shows.
Prefer the config: it is one place a reviewer sees what the codebase
holds itself to, and the CLI runs it with no test file at all.

## 4. Sweeps for robustness

A page holds at one width and one language by accident.
Sweeps check the page-wide rules under the conditions real users bring:
narrow windows, longer translated text, 200% text, forced colors,
dark scheme, right-to-left.

```sh
bunx plautus check http://localhost:5173 --sweep 320 --sweep pseudo --sweep dark
```

The CLI reports each variant's findings.
In tests, `sweep` takes the same tokens and holds them to a named
baseline, so a known finding is tracked debt and a new one fails;
see [sweeps](rules.md#sweeps).

## 5. Baselines for drift

Pixel and layout parity is a different question: not "is this right?"
but "did this change?"
Baselines answer it, per browser and platform,
each named after its test.

```ts
await expect(page).toMatchBaseline();
```

The first run writes each baseline beside the test in `__plautus__/`;
commit those files, and ignore `.plautus/` artifacts.
With `CI` set a missing baseline fails instead of writing.
Accept a change deliberately: `PLAUTUS_UPDATE=1 bun test` rewrites only
the baselines that moved, and prints what changed for review.
See [baselines](baselines.md) for the full mechanics.

Rules or baselines, by question:

| Question                         | Check               |
| -------------------------------- | ------------------- |
| Is it right by a principle?      | A design rule       |
| Is it unchanged since accepted?  | A named baseline    |
| Is it identical pixel for pixel? | `toMatchBaseline` |

## In CI

One workflow, both gates:

```yaml
- run: bun install
- run: bunx statius install chromium webkit
- run: bunx plautus check "$PREVIEW_URL" --json
- run: bun run e2e
```

`bun run e2e` is `statius test` with its `--serve` dev server,
running the matcher suites and their baselines.
Set `CI` (CI systems do) so a missing baseline fails rather than writing
itself a pass.
Install both browsers only if both run;
Chromium alone is a complete gate for most suites.

## For agents

Paste this into a consumer repo's `AGENTS.md`
(or the file its agents read) so UI work self-checks:

```md
## UI checks (plautus)

- After UI changes, run `bunx plautus check <url> --json`.
  Exit 0 is clean, 1 is findings, 2 is a broken call (fix
  the command, config, or browser install it names).
- Fix findings by `kind` and `path`; rerun until clean.
  Each finding names its principle: fix the layout, not
  the message.
- Never widen a tolerance, add a `hidden` selector, or
  rewrite a baseline just to make a failure pass. If a
  rule looks wrong, adjust its options in
  `plautus.config.ts` and say why, in the open.
- Baselines: `PLAUTUS_UPDATE=1 bun test` accepts moves.
  Inspect the printed changes first; commit `__plautus__/`.
- New components: add scoped rules (alignment, pitch,
  grouping) to `plautus.config.ts` rather than skipping
  checks. `bunx plautus why <rule>` states each principle.
```

## Related

- [API](api.md)
- [Design rules](rules.md)
- [CLI](cli.md)
- [Baselines](baselines.md)
