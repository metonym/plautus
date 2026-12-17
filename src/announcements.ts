// Announcements: what a page's live regions said while an action ran,
// as a screen reader is told it. A MutationObserver goes in before the
// action; after it, the page settles and the observer's batches are
// read until two frames pass with nothing new, then it is taken out.
// A batch is one task's changes, which is the grain the accessibility
// tree sees them at, so a region inserted in the same batch as its
// text is a region inserted holding it.

import { PlautusError } from "./errors.ts";
import { SETTLE_TIMEOUT_MS, type SettlePage, settlePage } from "./settle.ts";
import { didYouMean } from "./suggest.ts";

/** Options for `announcements`. */
export interface AnnouncementsOptions {
  /**
   * How long in ms each wait after the action lasts: settling, then
   * the quiet that ends the recording. Default 1,000.
   */
  readonly timeoutMs?: number;
  /**
   * Also return what a region inserted already holding its text said,
   * which screen readers mostly miss, marked `inserted`. Default false.
   */
  readonly inserted?: boolean;
}

/** One thing a live region said while an `announcements` action ran. */
export interface Announcement {
  /**
   * What it said, whitespace collapsed: the whole region's visible
   * text when it is atomic, else the text the change added.
   */
  readonly text: string;
  /**
   * `assertive` interrupts the reader, `polite` waits for a pause:
   * `aria-live`'s value, else `assertive` for `role="alert"` and
   * `polite` for `status`, `log` and `<output>`.
   */
  readonly politeness: "polite" | "assertive";
  /** The region, as a short CSS path such as `div#toast`. */
  readonly path: string;
  /**
   * Whether the region was inserted already holding its text. Only an
   * alert is returned so by default, since screen readers announce an
   * inserted alert and mostly miss any other inserted region.
   */
  readonly inserted: boolean;
}

const OPTION_KEYS = ["timeoutMs", "inserted"];

// One recording per page at a time, since a second observer would
// read the first one's state.
const STATE_KEY = "plautus.announcements";

function checkOptions(options: AnnouncementsOptions): void {
  for (const key of Object.keys(options)) {
    if (OPTION_KEYS.includes(key)) continue;
    throw new PlautusError(
      "PL_USAGE",
      `plautus: announcements doesn't take ${key}; it takes ${OPTION_KEYS.join(", ")}${didYouMean(key, OPTION_KEYS)}`,
    );
  }
  const { timeoutMs, inserted } = options;
  if (
    timeoutMs !== undefined &&
    !(
      typeof timeoutMs === "number" &&
      Number.isFinite(timeoutMs) &&
      timeoutMs > 0
    )
  )
    throw new PlautusError(
      "PL_USAGE",
      `plautus: announcements: timeoutMs is how long in ms each wait lasts, above 0, not ${typeof timeoutMs === "number" ? String(timeoutMs) : JSON.stringify(timeoutMs)}`,
    );
  if (inserted !== undefined && typeof inserted !== "boolean")
    throw new PlautusError(
      "PL_USAGE",
      `plautus: announcements: inserted is true or false, not ${JSON.stringify(inserted)}`,
    );
}

// Page side, self-contained as every function statius evaluates must
// be. Returns false when a recording is already on, so the node side
// can say so before running the action.
function startInPage(arg: {
  readonly key: string;
  readonly inserted: boolean;
}): boolean {
  const key = Symbol.for(arg.key);
  if (Reflect.get(window, key) !== undefined) return false;
  interface Entry {
    text: string;
    politeness: "polite" | "assertive";
    path: string;
    inserted: boolean;
  }
  interface Held {
    readonly nodes: Set<Node>;
    readonly inserted: boolean;
  }
  const entries: Entry[] = [];
  const held = new Map<Element, Held>();
  const state = { entries, held, changes: 0, flush: () => {}, stop: () => {} };

  // spec: aria-live wins over a role's implicit value, and `off`
  // turns a region off (WAI-ARIA 1.2, aria-live).
  const politenessOf = (el: Element): "polite" | "assertive" | "off" | null => {
    const live = el.getAttribute("aria-live")?.trim().toLowerCase();
    if (live === "polite" || live === "assertive" || live === "off")
      return live;
    const role = roleOf(el);
    if (role === "alert") return "assertive";
    if (role === "status" || role === "log") return "polite";
    return null;
  };
  // spec: an <output> with no role of its own maps to status
  // (HTML-AAM), so it speaks as one.
  const roleOf = (el: Element): string => {
    const role = el.getAttribute("role")?.trim().toLowerCase().split(/\s+/)[0];
    if (role !== undefined && role !== "") return role;
    return el.localName === "output" ? "status" : "";
  };
  const regionOf = (node: Node): Element | null => {
    for (
      let el = node instanceof Element ? node : node.parentElement;
      el !== null;
      el = el.parentElement
    ) {
      const politeness = politenessOf(el);
      if (politeness === "off") return null;
      if (politeness !== null) return el;
    }
    return null;
  };
  // spec: alert and status are atomic unless aria-atomic says not
  // (WAI-ARIA 1.2, the roles' implicit values); log is not.
  const atomicOf = (el: Element): boolean => {
    const atomic = el.getAttribute("aria-atomic")?.trim().toLowerCase();
    if (atomic === "true") return true;
    if (atomic === "false") return false;
    const role = roleOf(el);
    return role === "alert" || role === "status";
  };
  // spec: a region out of the accessibility tree says nothing, so
  // these count as hidden: display none
  // on it or above it (the `hidden` attribute included), visibility
  // hidden on it, or aria-hidden on it or above it.
  const hiddenOf = (region: Element): boolean => {
    if (getComputedStyle(region).visibility !== "visible") return true;
    for (let el: Element | null = region; el !== null; el = el.parentElement) {
      if (el.getAttribute("aria-hidden") === "true") return true;
      if (getComputedStyle(el).display === "none") return true;
    }
    return false;
  };
  const busyOf = (region: Element): boolean =>
    region.closest('[aria-busy="true"]') !== null;
  // The text a reader gets: text nodes a reader sees, with a space at
  // each block's edges so "Saved<div>2 files</div>" reads as two words.
  const textOf = (node: Node): string => {
    const parts: string[] = [];
    const walk = (current: Node): void => {
      if (current instanceof Text) {
        const parent = current.parentElement;
        if (
          parent !== null &&
          getComputedStyle(parent).visibility === "visible"
        )
          parts.push(current.data);
        return;
      }
      if (!(current instanceof Element)) return;
      if (current.getAttribute("aria-hidden") === "true") return;
      const display = getComputedStyle(current).display;
      if (display === "none") return;
      const block = !display.startsWith("inline") && display !== "contents";
      if (block || current.localName === "br") parts.push(" ");
      for (const child of current.childNodes) walk(child);
      if (block) parts.push(" ");
    };
    walk(node);
    return parts.join("").replace(/\s+/g, " ").trim();
  };
  // Shaped as a finding's path, so a test names a region as an audit
  // names an element: up to four steps, ending early at an id or a
  // test id.
  const pathOf = (el: Element): string => {
    const steps: string[] = [];
    for (
      let node: Element | null = el;
      node !== null && node !== document.documentElement && steps.length < 4;
      node = node.parentElement
    ) {
      const tag = node.localName;
      const testId = node.getAttribute("data-testid");
      if (node.id !== "") {
        steps.unshift(`${tag}#${CSS.escape(node.id)}`);
        break;
      }
      if (testId !== null) {
        steps.unshift(`${tag}[data-testid="${testId}"]`);
        break;
      }
      let step =
        tag +
        Array.from(node.classList)
          .slice(0, 2)
          .map((name) => `.${CSS.escape(name)}`)
          .join("");
      const parent = node.parentElement;
      if (parent !== null) {
        const same = Array.from(parent.children).filter(
          (child) => child.localName === tag,
        );
        if (same.length > 1) step += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      steps.unshift(step);
    }
    return steps.join(" > ");
  };
  const say = (region: Element, nodes: Set<Node>, inserted: boolean): void => {
    if (!region.isConnected || hiddenOf(region)) return;
    // MDN, ARIA live regions: an alert is announced even when inserted
    // holding its message; any other region must be there before
    // its text changes.
    if (inserted && !arg.inserted && roleOf(region) !== "alert") return;
    const live = Array.from(nodes).filter(
      (node) =>
        node.isConnected && (region.contains(node) || node.contains(region)),
    );
    const whole =
      inserted ||
      atomicOf(region) ||
      live.some((node) => node.contains(region));
    const tops = live
      .filter(
        (node) => !live.some((other) => other !== node && other.contains(node)),
      )
      .sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
      );
    const text = whole
      ? textOf(region)
      : tops.map(textOf).join(" ").replace(/\s+/g, " ").trim();
    if (text === "") return;
    const politeness = politenessOf(region);
    if (politeness !== "polite" && politeness !== "assertive") return;
    entries.push({ text, politeness, path: pathOf(region), inserted });
  };
  const take = (records: readonly MutationRecord[]): void => {
    const added = new Set<Node>();
    const changed = new Map<Element, Set<Node>>();
    const change = (region: Element, node: Node): void => {
      const nodes = changed.get(region) ?? new Set<Node>();
      nodes.add(node);
      changed.set(region, nodes);
    };
    let busyChanged = false;
    for (const record of records) {
      if (record.type === "attributes") {
        busyChanged = true;
        continue;
      }
      if (record.type === "characterData") {
        const region = regionOf(record.target);
        if (region !== null) change(region, record.target);
        continue;
      }
      for (const node of record.addedNodes) {
        added.add(node);
        const region = regionOf(node);
        if (region !== null) {
          change(region, node);
          continue;
        }
        if (!(node instanceof Element)) continue;
        for (const inner of node.querySelectorAll(
          "[aria-live], [role], output",
        ))
          if (regionOf(inner) === inner) change(inner, inner);
      }
    }
    for (const [region, nodes] of changed) {
      const inserted = Array.from(added).some((node) => node.contains(region));
      // A change to a region still holding earlier ones joins them, so
      // what a busy region gathered is said once, in document order,
      // even when busy clears in the batch that adds the last of it.
      if (held.has(region) || busyOf(region)) {
        const kept = held.get(region) ?? { nodes: new Set<Node>(), inserted };
        for (const node of nodes) kept.nodes.add(node);
        held.set(region, kept);
        continue;
      }
      say(region, nodes, inserted);
    }
    if (busyChanged || held.size > 0)
      for (const [region, kept] of held) {
        if (region.isConnected && busyOf(region)) continue;
        held.delete(region);
        say(region, kept.nodes, kept.inserted);
      }
    if (changed.size > 0 || busyChanged) state.changes += 1;
  };
  const observer = new MutationObserver(take);
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["aria-busy"],
  });
  state.flush = (): void => {
    take(observer.takeRecords());
  };
  state.stop = (): void => {
    observer.disconnect();
    Reflect.deleteProperty(window, key);
  };
  Reflect.set(window, key, state);
  return true;
}

// Page side: waits a frame at a time, on the real frame and timer
// freeze kept, until two frames pass with no change to a live region,
// no busy region holds a change, and no timeout `trackTimers` saw and
// no request `trackRequests` saw is pending, or `timeoutMs` passed.
// Then it reads what was said and takes the observer out. Null when
// the recording is gone, as it is after a navigation.
async function readInPage(arg: {
  readonly key: string;
  readonly timeoutMs: number;
}): Promise<unknown> {
  const key = Symbol.for(arg.key);
  const state: unknown = Reflect.get(window, key);
  if (typeof state !== "object" || state === null) return null;
  const field = (name: string): unknown => Reflect.get(state, name);
  const kept: unknown = Reflect.get(window, "__plautusTimers");
  const keep = (name: string): unknown =>
    typeof kept === "object" && kept !== null
      ? Reflect.get(kept, name)
      : undefined;
  const keptFrame = keep("requestAnimationFrame");
  const keptTimeout = keep("setTimeout");
  const frame = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (typeof keptFrame === "function")
        Reflect.apply(keptFrame, undefined, [() => resolve()]);
      else requestAnimationFrame(() => resolve());
    });
  let expired = false;
  // Marked, since trackTimers would otherwise count this cap as a
  // delay the page has pending.
  const expire = (): void => {
    expired = true;
  };
  Reflect.set(expire, Symbol.for("plautus.settle"), true);
  if (typeof keptTimeout === "function")
    Reflect.apply(keptTimeout, undefined, [expire, arg.timeoutMs]);
  else setTimeout(expire, arg.timeoutMs);
  const pending = (): boolean => {
    const held: unknown = field("held");
    if (held instanceof Map && held.size > 0) return true;
    const timers: unknown = Reflect.get(window, "__plautusPending");
    const timeouts: unknown =
      typeof timers === "object" && timers !== null
        ? Reflect.get(timers, "pending")
        : undefined;
    if (timeouts instanceof Map && timeouts.size > 0) return true;
    const requests: unknown = Reflect.get(
      window,
      Symbol.for("plautus.requests"),
    );
    return (
      typeof requests === "object" &&
      requests !== null &&
      Number(Reflect.get(requests, "pending")) > 0
    );
  };
  let seen = Number(field("changes"));
  let still = 0;
  while (!expired && still < 2) {
    await frame();
    const changes = Number(field("changes"));
    if (changes === seen && !pending()) still += 1;
    else still = 0;
    seen = changes;
  }
  const flush: unknown = field("flush");
  if (typeof flush === "function") Reflect.apply(flush, undefined, []);
  const stop: unknown = field("stop");
  if (typeof stop === "function") Reflect.apply(stop, undefined, []);
  return field("entries");
}

// Page side, so an action that threw leaves no observer behind.
function stopInPage(key: string): void {
  const state: unknown = Reflect.get(window, Symbol.for(key));
  if (typeof state !== "object" || state === null) return;
  const stop: unknown = Reflect.get(state, "stop");
  if (typeof stop === "function") Reflect.apply(stop, undefined, []);
}

function isAnnouncement(value: unknown): value is Announcement {
  const field = (name: string): unknown => Reflect.get(Object(value), name);
  const politeness = field("politeness");
  return (
    typeof field("text") === "string" &&
    (politeness === "polite" || politeness === "assertive") &&
    typeof field("path") === "string" &&
    typeof field("inserted") === "boolean"
  );
}

/**
 * Records what the page's live regions announce while `action` runs,
 * in order: changes to an `aria-live` region, a `role` of `status`,
 * `alert` or `log`, or an `<output>`. An atomic region (`aria-atomic`,
 * or an alert or status) says its whole text, any other the text a
 * change added; a region `aria-busy` holds says it once busy clears,
 * and a hidden one says nothing. A region inserted already holding
 * its text is left out unless it is an alert, since screen readers
 * mostly miss it. After the action, it waits for the page to settle
 * and two quiet frames, each wait capped at `timeoutMs`.
 *
 * ```ts
 * const said = await announcements(page, () => page.click("#save"));
 * expect(said).toEqual([
 *   { text: "Saved", politeness: "polite", path: "p#status", inserted: false },
 * ]);
 * ```
 */
export async function announcements(
  page: SettlePage,
  action: () => unknown,
  options: AnnouncementsOptions = {},
): Promise<readonly Announcement[]> {
  checkOptions(options);
  if (typeof action !== "function")
    throw new PlautusError(
      "PL_USAGE",
      'plautus: announcements takes the action to record as a function, as () => page.click("#save")',
    );
  const timeoutMs = options.timeoutMs ?? SETTLE_TIMEOUT_MS;
  const started = await page.evaluate(startInPage, {
    key: STATE_KEY,
    inserted: options.inserted ?? false,
  });
  if (!started)
    throw new PlautusError(
      "PL_USAGE",
      "plautus: announcements is already recording this page; await one before starting another",
    );
  try {
    await action();
    await settlePage(page, { timeoutMs });
  } catch (error) {
    await page.evaluate(stopInPage, STATE_KEY).catch(() => undefined);
    throw error;
  }
  const said: unknown = await page.evaluate(readInPage, {
    key: STATE_KEY,
    timeoutMs,
  });
  if (said === null)
    throw new PlautusError(
      "PL_USAGE",
      "plautus: announcements: the page navigated during the action, and the recording went with the old document; record one document's announcements at a time",
    );
  if (!Array.isArray(said) || !said.every((entry) => isAnnouncement(entry)))
    throw new PlautusError(
      "PL_INTERNAL",
      "plautus: announcements: the recorder returned no announcements",
    );
  return said;
}
