# Clean runs

A clean run is a test during which the page logged no console error,
threw or rejected nothing it left uncaught, lost no request,
and got no status of 400 or above for anything it loaded.
`watch(page)` records the run, and `toBeClean` holds it.
It is also the one setup call for everything plautus records over time:
await it before the first `goto`.

```ts
// tests/home.spec.ts
import { matchers, watch } from "plautus";
import { expect as base, test } from "statius/test";

const expect = base.extend(matchers);

test("the home page runs clean", async ({ page }) => {
  const run = await watch(page, { ignore: [/favicon/] });
  await page.goto("/");
  await expect(run).toBeClean();
});
```

A run that wasn't clean fails with one line per problem:

```text
expect(watch).toBeClean()
✗ 5 problems while the test ran

  status         404 Not Found · /missing.png
  uncaught       TypeError: thrown on purpose · /watch-app.js:3
  console.error  logged on purpose
  uncaught       Error: rejected on purpose · /watch-noisy:7
  failed         net::ERR_FAILED · /blocked/data

  to ignore one, name its text or URL: watch(page, { ignore: ["/missing.png"] })
  a page that logs errors has a fault its user may never see, but will hit
  Robustness (a clean run; no WCAG criterion covers it)
```

## Why a clean run

No WCAG criterion asks for a clean console.
The check traces to robustness, the principle the
[sweeps and the reflow rules](rules.md#robustness) serve:
a page holds up under conditions its author didn't try.
An error in the console is a fault the test's path stepped around,
a request that failed is content that didn't show,
and a 404 is a link to nothing.
The person using the page may never see the message,
but they will hit the fault: on another path, another browser,
or another day.

## What it records

`watch(page)` listens to statius's page events from the moment it's
called, so call it before the first `goto`.
Each event in `run.events` has a `kind`, its `text`,
the `url` and `line` where the browser says, null where it doesn't,
and `at`, in ms since `watch` started.

| Kind | What happened | `url` |
| --- | --- | --- |
| `error` | `console.error` | null |
| `warning` | `console.warn`, with `warnings: true` | null |
| `uncaught` | an exception or a promise rejection nothing caught | the script, in Chromium |
| `failed` | a request that got no response | the request's |
| `status` | the page's document or a subresource answered 400 or above | the request's |

The page's document is the navigation answered at the URL the page
shows, `#` aside, so a redirect counts by where it ended,
and a `goto` to a page that answers 404 fails the run.
It joins `events` once the page shows it, in the place it arrived.
A test that opens a missing page on purpose ignores its
path: `watch(page, { ignore: ["/no-such-page"] })`.

`toBeClean` reads what was recorded when it runs.
An error a timer throws after the test's last step isn't seen,
so wait for what that step shows before holding the run.
`run.stop()` detaches the listeners and keeps what was recorded.

## What it arms

Besides its listeners, `watch` adds two scripts to the page,
in the current document and every one after it:

| Script | Tracks | Read by |
| --- | --- | --- |
| timers | each pending `setTimeout` longer than 0 ms and up to 1,000 | `settle(page, { timers: true })` ([Page capture](pages.md)), `announcements` ([Announcements](a11y.md#announcements)) |
| requests | each fetch and XMLHttpRequest, and when the page first showed it was busy | the `feedback` rule ([Design rules](rules.md#feedback)), `announcements` |

Without them, `settle(page, { timers: true })` and the `feedback` rule
outside a sweep throw, and `announcements` doesn't wait for a pending
timeout or request.
Both change nothing the page does: a timeout still fires when it would,
and a request still goes out as sent.

`run.stop()` leaves both in the page,
since `settle` and `feedback` may still read them after the
recording ends.
Under `freeze`, await `watch` first,
so the request tracker times requests by the real clock;
the clock's own timeouts are never tracked,
since they fire only when the test runs the clock.

## Allowing a known problem

`ignore` takes strings, found anywhere in an event's text or URL,
and RegExps, tested against each.
A match is left out of `events`, and the failure counts it as allowed.

```ts
const run = await watch(page, {
  ignore: ["/favicon.ico", /ResizeObserver loop/],
  warnings: true, // also record console.warn; default false
  status: false, // leave out 400 and above; default true
});
```

A warning is often a library's deprecation notice,
so warnings are off unless asked for.
Turn `status` off for a page whose 404s a test provokes on purpose,
and keep it on everywhere else.

## Chromium and WebKit

Both engines report the same kinds, with these differences:

- **Where an exception came from.**
  Chromium's error carries its stack,
  so `url` and `line` name the script; WebKit's carries neither,
  and they're null.
- **Rejections.**
  WebKit names one `Unhandled Promise Rejection: …`.
  Chromium reports it as the error it rejected with,
  and a rejection with a value that isn't an Error as
  `Uncaught (in promise)`, without the value.
- **Failed loads.**
  WebKit also logs each one as a console
  error, `Failed to load resource: …`.
  That line is left out, since the `status` or `failed` event names the
  same load with its URL.
- **Blocked requests** read `net::ERR_FAILED` in Chromium
  and `Blocked by Web Inspector` in WebKit.
- **A frame's document.**
  WebKit reports it as a subresource,
  so a frame answered 404 is a `status` event.
  Chromium marks it as a navigation, and only the page's own document
  counts, so it's left out.

## Not supported

- **Aborted requests.**
  A navigation away, or an `AbortController` dropping a stale request,
  is the page's own choice, so `net::ERR_ABORTED` and a cancelled load
  are left out.
- **Workers.**
  An error in a web worker or a service worker isn't a page event,
  so it isn't recorded.
- **Where a console message came from.**
  statius reports a message's type and text only,
  so `url` and `line` are null for `error` and `warning`.
- **Under `freeze`,** every other origin is aborted,
  and each such request is recorded as `failed`.
  Allow those origins, or freeze with `external: "empty"`,
  which answers them 204.

## Related

- [API](api.md): `watch`, `toBeClean` and their types
- [CLI](cli.md): `plautus check --clean`,
  the same watch on a page with no test file
- [Design rules](rules.md): robustness, and the sweeps that test it
- [Page capture](pages.md): settling and freezing a page
- [Request order](request-order.md): the other recorder of a
  run's requests
