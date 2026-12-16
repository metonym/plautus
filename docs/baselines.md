# Baselines on disk

A baseline is the expected image, layout or aria tree a matcher reads
from a file beside the test, written by the first run and committed.

A name instead of an expected value reads a stored baseline beside the
test file:

```ts
await parityExpect(page).toMatchScreenshot("home");
parityExpect(png).toMatchImage("home");
await parityExpect(page).toMatchLayoutHash({ name: "home" });
await parityExpect(page).toMatchAriaTemplate({ name: "home" });
```

For `tests/home.test.ts` they live under
`tests/__plautus__/home.test.ts/`: `home.chromium-darwin.png`,
`home.chromium-darwin.layout.json` (the `[data-plautus]` nodes, sorted
by id), and `home.aria.yml`
(the aria snapshot, used as a template, so a regex name or fewer
children written by hand still holds).
`toMatchImage` also takes `{ name }`;
the layout and aria matchers take only `{ name }`,
since a string there is already a hash or a template.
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
