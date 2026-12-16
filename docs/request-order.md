# Request order

The request order log records requests as the page sends them
and responses as they arrive, so a test can hold fast typing to its
order and a page to the latest response.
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

## Related

- [Performance gates](perf.md)
