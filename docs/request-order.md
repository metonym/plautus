# Request order

The request order log records requests as the page sends them
and responses as they arrive, so a test can hold fast typing to its
order and a page to the latest response,
and `toSendOnce` holds one action to one request.
It lives in `plautus/order`, apart from the root so a suite that watches
no requests doesn't load it.

`createRequestOrderLog()` is a 512-entry ring buffer that records
requests in send order.
The buffer never grows past its capacity:
once full, each push overwrites the oldest entry,
so a long run keeps only the last 512.

```ts
import { createRequestOrderLog, startRequestOrder } from "plautus/order";

const log = createRequestOrderLog();
log.push("http://localhost/intent?seq=1");
log.urls(); // send order, capped at 512
const attached = startRequestOrder(page, { filter: "/intent" });
attached.log.urls(); // requests from the page, in send order
attached.stop();
```

`compareRequestOrder(actual, expected)` holds a log, entries,
or URLs to an expected order.
It reads full URLs as paths, so `http://localhost/intent?seq=1` matches
`/intent?seq=1`, and an expected order may be the paths
or the `seq` numbers 1..N.
`extractSeq(url)` reads the integer from `?seq=N`.

```ts
import { compareRequestOrder } from "plautus/order";

compareRequestOrder(log, ["/intent?seq=1", "/intent?seq=2", "/intent?seq=3"]);
compareRequestOrder(log, [1, 2, 3]);
```

`toRequestInOrder`, from `orderMatchers`,
holds the same order to a matcher, failing loudly with the actual
and expected sequences:

```ts
import { orderMatchers } from "plautus/order";
import { expect as base } from "statius";

const expect = base.extend(orderMatchers);
expect(log).toRequestInOrder([
  "/intent?seq=1",
  "/intent?seq=2",
  "/intent?seq=3",
]);
expect(log).toRequestInOrder([1, 2, 3]);
```

The unit suite pushes 600 intents and holds the last 512 in send order,
and the browser suite types 12 characters fast with no delay
and holds the send order and the server arrival order to 1..12.

## Stale responses

Send order rarely breaks.
The race fast typing loses is a slow earlier response that lands after a
later one and overwrites its render.
`startResponseOrder(page)` logs each response in the order it reached
the page, with the `seq` its URL names
(`extractSeq`, or your `seq` reader),
and counts the matching requests still in flight.
`toRenderLatestResponse` waits for those bodies, two frames,
then reads the seq the page rendered from the first element with a
`data-plautus-seq` attribute (`readRenderedSeq`),
or through your `read`.
It passes when that seq is the highest one whose response arrived:

```ts
import { startResponseOrder } from "plautus/order";

const responses = startResponseOrder(page, { filter: "/intent" });
// type, then:
await expect(page).toRenderLatestResponse(responses);
await expect(page).toRenderLatestResponse(responses, {
  read: (page) => page.evaluate(() => Number(document.title)),
});
responses.stop();
```

The page renders `<output data-plautus-seq="12">`;
set the attribute wherever it writes a response.
A stale response fails with the arrival order,
the rendered seq and the latest seq:

```text
✗ Page shows response 1, not the latest, 12

  arrived  2  3  4  5  6  7  8  9  10  11  12  1

  response 1 arrived last and overwrote 12
  drop a response older than the one shown
```

No responses, a page with no seq, or a seq that never arrived fail too.
`compareRenderedResponse(arrivals, rendered)` is the same check on a
log, its entries, or the seqs in arrival order,
and the matcher takes a rendered seq in place of a page.
The browser suite holds seq 1 back 300 ms:
a page that renders every response shows 1 and fails,
and a page that ignores responses older than the one it shows keeps 12
and passes, with the send order 1..12 in both.

## One send per action

A double click, a retry, or a debounce that never clears its timer sends
a save twice.
A POST isn't idempotent
([RFC 9110, Idempotent methods](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)),
so the server stores, posts or charges twice,
and preventing the slip beats reporting it
([Error prevention](https://www.nngroup.com/articles/ten-usability-heuristics/),
Nielsen's fifth heuristic).
`toSendOnce(urlGlob, action)`, from `orderMatchers`,
hears the page's requests from before the action until it resolves
and the page goes quiet, then passes when exactly one request's URL
matched the glob:

```ts
import { orderMatchers } from "plautus/order";
import { expect as base } from "statius";

const expect = base.extend(orderMatchers);
await expect(page).toSendOnce("/api/save", () => page.dblclick("#save"));
await expect(page).toSendOnce("/api/save", () => page.click("#save"), {
  method: "POST",
});
```

The glob is the one the `fail=` sweep setting and the `feedback` rule's
`include` take: `*` within a path segment, `**` across them,
and one that starts with `/` matches that path on any origin,
with any query after it.
Any method counts unless `method` names one,
so a save followed by a reload of the same URL counts the save alone.
A redirect's next hop is the same send and counts once.

Quiet is two frames with no timeout pending and no request the action
started in flight, read again until a round starts no request,
so a send that a debounce or a response's handler makes after the click
still counts.
Timeouts up to 1,000 ms are waited on,
as `settle`'s `timers` waits them; `timeoutMs` caps the whole wait,
the `expect`'s timeout by default.
Two sends fail with each method and URL,
and how long after the first the others went:

```text
✗ Sent /api/save 2 times, expected once

  POST  /api/save
  POST  /api/save  +38 ms

  disable the control while its request is in flight, or drop a repeat
  a second click or a late retry saves, posts or charges twice
  Error prevention (non-idempotent requests, RFC 9110 §9.2.2)
```

An action that sends no matching request fails in its own words,
listing up to five requests it sent instead,
so a glob that misses shows its near miss:

```text
✗ Sent no request matching /api/save · the action sent no request
```

`.not` fails before the action runs,
since it would pass a lost save and a doubled one alike;
read `startRequestOrder(page).log` to hold another count.
The receiver is the page, which the requests belong to;
act on a locator inside the action.
A navigation during the action ends the waits in the page;
the requests in flight are waited for all the same.
The browser suite double clicks a save button in Chromium and WebKit:
unguarded, or debounced without clearing its timer,
it sends twice and fails; disabled while its request is in flight,
or debounced, it sends once and passes.

## Related

- [Performance gates](perf.md)
