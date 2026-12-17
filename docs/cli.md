# CLI

`plautus check` runs the design rules on pages in a real browser
and reports every finding at once, with no test file to write.
`plautus why <rule>` prints one rule's principle, source, and cost.

```sh
bun add -d plautus statius
bunx statius install chromium
bunx plautus check http://localhost:5173
bunx plautus why pitch
```

Install first, as above.
`bunx` runs the local plautus when one is installed,
and `check` loads statius from beside plautus itself.
Without a local install, `bunx` downloads an isolated copy whose cache
holds no statius: `--help` and `why` work there,
and `check` exits 2 naming the install instead of failing obscurely.

## Config

`plautus.config.ts` (or `.json`) is found walking up from the working
directory, stopping at the first `package.json`;
a `--config` path names one outright.
An unknown key exits 2 naming the file and every bad key at once,
in every preset too, chosen or not.
Flags override the matching field.

```ts
export default {
  baseUrl: "http://localhost:5173",
  urls: ["/", "/checkout"],
  browser: "webkit",
  rules: [
    { rule: "aligned", selector: "form label", edge: "inline-start" },
    {
      rule: "tokens",
      colors: ["#161616", "#ffffff", "#0f62fe"],
      fontSizes: [12, 14, 16],
    },
  ],
  sweeps: ["320", "pseudo", "dark"],
};
```

`url` names one page instead of `urls`.
`urlsFile` reads the pages from a file beside the config instead,
one per line (`#` lines are comments),
so a generated route list needs no hand-copying into the config.
Pages it names join `urls`.
A rule entry takes the options its matcher takes,
plus the `selector` to check instead of the page.
An option only some rules read
(`ratio` and `items` for `proximity`, `tokensFile` and the token sets
for `tokens`, `include` for `tabular`) is a config error on any other
rule, as is a `ratio` of 0 or less.
A `dialog` entry needs the `selector` of the trigger that opens it,
as `{ rule: "dialog", selector: "#delete", scrollLock: true }`,
so `--rule dialog` alone exits 2.
A `--rule` flag adds a page-wide rule to the config's,
and `--sweep` replaces the config's sweeps.
`cases` checks each page once for every combination of its query params,
as a sweep's `cases` does:
`cases: { kind: ["primary", "secondary"], size: ["sm", "lg"] }` checks
each URL 4 times, the params set beside its own,
so a finding names its case by its URL.
It applies to the URLs a command line passes too.
No flag sets it, since a shell's braces write the same URLs
out: `plautus check '/button?kind='{primary,secondary}`.

## Check

Each page loads and settles, then the rules run:
by default the page-wide set
(`overflow`, `borders`, `fits`, `ring`, `clickable`, `target`,
`readable`, `contrast`, `scroll`, `images`, `motion`),
or the config's rules when it names some.
A sweep token also checks each page under that variant,
after the base variant: a width in px, a size as `1280x400`,
`pseudo` (longer accented text, as a translation runs),
`cjk` (full-width Chinese, Japanese and Korean characters),
`emoji` (an emoji added to each text),
`bidi` (a right-to-left run with digits in each text),
`zoom` (200% text, or `zoom=1.5`), `spacing` (WCAG 1.4.12 text spacing),
`forced` (forced colors), `dark` or `light`, `calm` (reduced motion),
`rtl` or `ltr`, `nofonts`
(the fallback fonts, as when web fonts fail to load),
`scrollbars` (classic 15 px scrollbars), `print` (print media),
`coarse` (a touch screen's coarse pointer and no hover),
`slow` (every request answered 2 s late, as a slow mobile network),
`offline` (the browser offline once the page opened),
and `fail=<glob>`
(requests whose URL matches answered 500, as `fail=/api/*`).
Several in one token set them together,
as `--sweep "320 forced"` or `--sweep "320 slow"`;
a test's `sweep` takes the same tokens.
With `--rule feedback`, check tracks each page's requests from before it
opens, so `plautus check <url> --rule feedback --sweep "320 slow"` names
each request the page showed nothing for while it waited.
`--axe` also runs an axe-core sweep; it needs `bun add -d axe-core`.
Chromium leases statius's daemon browser by default,
so repeat checks skip the launch; `--no-daemon` launches
Chromium directly.

`--baseline <name>` holds findings to a named baseline beside the config
(or the working
directory, `__plautus__/check/<name>.<browser>.sweep.json`).
The first run writes it, outside CI; after that a known finding holds,
a new one fails by name, and one that stopped occurring fails
until `--update` accepts the current set.
Commit the baseline, as CI never writes one.

`--budget <n>` tolerates up to n findings before failing,
counted after any baseline settles; `summary.budget` reports the limit,
the count, and how far over it ran.

`--cls <max>` fails past that cumulative layout shift
while a page mounts, measured from navigation to settle
and scored as the [`shift` rule](rules.md#stability) scores it:
the largest session window, input-driven shifts left out.
It is a budget of its own, apart from findings:
neither `--budget` nor a baseline lets a shift through.
`summary.cls` reports the budget, the worst shift, and `over`,
each page and variant past it with its score.
A width, color, motion, print, touch,
`slow` or `fail=` sweep reloads the page and is measured;
a sweep applied after the page opens
(`rtl`, `ltr`, `pseudo`, `cjk`, `emoji`, `bidi`, `zoom`, `spacing`,
`nofonts`, `scrollbars`, `offline`) shares the default's mount
and moves the page itself, so it isn't.
A `shift` entry in `rules` holds the same score as a finding,
naming the elements that moved, on the same pages and variants.
Chromium reports layout shift; another browser exits 2 naming that
instead of passing unmeasured, for `--cls` and the `shift` rule alike.
`touch` and `states` force states through DevTools,
and the `coarse` sweep turns on touch through it,
so on another browser check exits 2 before it launches.

`--clean` also fails on what a page reports going wrong as it loads
and settles, as [`toBeClean`](watch.md) holds a test's run:
a console error, an exception or promise rejection nothing caught,
the page or a subresource answered 400 or above,
and a request that got no answer.
Each is a finding under the rule `clean`, its `kind` `console.error`,
`uncaught`, `status` or `failed`, its `path` the request
or the script that threw (as a path on the page's own origin),
or `page` where the browser names neither,
and its `message` the text's first line.
No line number or time goes in, so the key holds from run to run,
and `--baseline`, `--budget`, `--report` and every format take a problem
as they take a rule's finding.
The watch starts before the page opens and stops once it settles,
before the rules' probes hover, press and click.
A sweep that reloads the page is watched through its own load;
one set after the page opens, from its setting to the settle.
A problem is named once per page, under the first variant that hit it,
the default first, so a variant names only what its load added.
`plautus why clean` prints the principle.

What only a test run produces is left out,
and what a person on the page would hit is kept:

- `fail=` and `offline` break requests on purpose,
  so under them a `status` or `failed` request is left out;
  what the page logs or throws in reply is kept.
- An aborted request is the page's own choice
  (a navigation away, an `AbortController`), and is left out.
- WebKit logs each failed load a second time as a console error;
  the `status` or `failed` problem names it once.
- A headless browser fetches no favicon, declared or not,
  so a missing one never shows.
- The page's own document and each frame's count, as in `watch`:
  a URL that answers 400 or above is a `status` problem,
  under its path on the page's origin and whole on another,
  and a redirect counts by the page it ended on.
  Under `fail=` they are left out with the other requests;
  the default variant still names them.

`clean: true` in the config turns it on,
and `clean: { ignore: [...] }` turns it on leaving out what an entry
matches: a string found in a problem's text or URL,
or a RegExp tested against each, as `watch` takes them
(a `.json` config takes strings).
`--clean=false` turns the config's off for one run,
and a preset's `clean` replaces the base's.

`--report <file>` also writes a standalone HTML experience page:
the verdict, the budgets and baseline drift, counts by rule,
and every finding.
It is a snapshot of this run; re-run to refresh it.
The config's `report` field names a path beside the config,
as `urlsFile` does; the flag's is from the working directory.

`--preset <name>` applies a named set from the config's `presets`:
its fields replace the base config's for that run,
so one repo keeps several stances in one file.
`url`, `urls` and `urlsFile` count as one field:
a preset that names any of them replaces all three.

Exit 0 is a passing verdict, 1 a failing one
(findings, problems while loading under `--clean`, baseline drift, a
missing baseline in CI, or a findings or layout-shift budget run over),
and 2 is called wrong: a bad flag or config, no statius or browser,
or a page that didn't open.
Every error names what to run next.

## Output

Every format leads with the same verdict: Clean, Held, Recorded,
Within budget, No baseline or Failed, with the reasons behind it.
Each names what it checked: the pages, the browser, a clean run,
the preset and the pages' file when they apply,
and where `--report` wrote its page
(`summary.clean`, `summary.preset`, `summary.urlsFile`,
`summary.report`); JSON carries the verdict as `summary.verdict`,
its word and reasons.

`--format human` (the default in a terminal) prints the verdict,
then findings grouped by rule with the principle each breaks.
The verdict counts rule findings and `--clean` problems apart,
as `2 findings · 3 problems while loading`.
A problem prints as `toBeClean` prints it, its kind, text,
and where it came from, and the footer names the `clean: { ignore }`
entry that would leave the first out:

```
✗ Failed · 3 problems while loading
  checked http://localhost:5173/ · chromium · clean run

  clean · Robustness (a clean run; no WCAG criterion covers it)
    status         404 Not Found · /missing.png
    console.error  logged on purpose
    uncaught       TypeError: thrown on purpose · /

✗ 3 problems while loading · fix and rerun
  to ignore one, set the config's clean: { ignore: ["/missing.png"] }
  a page that logs errors has a fault its user may never see, but will hit
```

`--format agent` is the default for a coding agent: the verdict line,
a line of what was checked, one line per baseline,
budget and report fact, then one tab-separated line per finding:
rule, kind, path, message, url, variant.
A failing `--clean` run adds the `clean: { ignore }` line before
the findings.
`--json` prints one object: data on stdout, logs on stderr.

```json
{
  "schemaVersion": 1,
  "ok": false,
  "command": "check",
  "summary": {
    "verdict": { "word": "Failed", "reasons": ["1 finding"] },
    "pages": 1,
    "findings": 1,
    "rules": 10,
    "byRule": { "overflow": 1 }
  },
  "findings": [
    {
      "rule": "overflow",
      "kind": "scrolls sideways",
      "path": "body > div.banner",
      "message": "page scrolls sideways by 720px",
      "principle": { "name": "Reflow", "principle": "WCAG 1.4.10" },
      "url": "http://localhost:5173/",
      "variant": "320"
    }
  ]
}
```

`kind` and `path` stay the same across runs and machines,
so an agent fixes by them and reruns.
`PLAUTUS_FORMAT` picks the format when no flag does.
Errors under `--json` are JSON too: `error.kind` says what to do
(fix the command, the config, or the browser),
and `error.code` is stable across releases.

## Related

- [Design rules](rules.md)
- [Accessibility checks](a11y.md)
