// Parity layout hash: rects plus curated computed styles
// per [data-parity] node, hashed so token drift is caught
// without a PNG decode. A spacing or color token that
// moves a box changes its rect or its computed color,
// and the hash moves with it. One evaluate collects every
// node, then a stable hash names the layout. Against a
// stored snapshot the compare runs node by node instead,
// rects within a subpixel tolerance and styles exact, so
// a layout holds across machines that round differently.

import { createHash } from "node:crypto";

import {
  ACCEPT,
  baselineFailure,
  type BaselineOptions,
  isNamedBaseline,
  type NamedBaseline,
  settleBaseline,
  shownPath,
  writeFileAtomic,
} from "./baseline.ts";
import type { ExpectMatcherState, MatcherReturnType } from "./matcher.ts";
import {
  cssColor,
  cssLength,
  cssName,
  failureMessage,
  messagePaint,
  nameRows,
  sig,
} from "./message.ts";
import type { Paint } from "./terminal.ts";

/**
 * The curated set of computed styles hashed per node.
 * Every entry is a token surface: spacing, color, box,
 * radius, shadow, type, or transform. Drift a token
 * introduces lands here or in the node's rect, so the
 * hash sees it without a screenshot.
 */
export const LAYOUT_HASH_PROPERTIES: readonly string[] = [
  "color",
  "backgroundColor",
  "borderColor",
  "borderWidth",
  "borderStyle",
  "borderRadius",
  "boxShadow",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "width",
  "height",
  "display",
  "position",
  "flexDirection",
  "justifyContent",
  "alignItems",
  "gap",
  "fontFamily",
  "fontSize",
  "lineHeight",
  "fontWeight",
  "letterSpacing",
  "opacity",
  "visibility",
  "transform",
];

/** Rect rounding for the hash, in fractional digits. */
export const LAYOUT_HASH_ROUND_TO = 2;

/**
 * How far, in CSS px, a rect's x, y, width, or height may
 * move against a stored snapshot and still pass. Half a
 * pixel absorbs subpixel rounding across machines; a one
 * pixel shift is a real move.
 */
export const LAYOUT_TOLERANCE_PX = 0.5;

/**
 * A rectangle in page coordinates: `getBoundingClientRect`
 * plus the scroll offset, so scrolling never moves it.
 */
export interface LayoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What one `[data-parity]` node reports for the hash. */
export interface LayoutNodeSnapshot {
  readonly id: string;
  readonly rect: LayoutRect;
  readonly styles: Readonly<Record<string, string>>;
}

/** Every node's snapshot for one page. */
export interface LayoutSnapshot {
  readonly nodes: readonly LayoutNodeSnapshot[];
}

/** Options for hashing and reading a layout. */
export interface LayoutHashOptions {
  /** Style properties to hash. Default curated set. */
  readonly properties?: readonly string[];
  /** Fractional digits for the rect. Default 2. */
  readonly roundTo?: number;
}

/** Options for comparing a layout against a snapshot. */
export interface LayoutCompareOptions extends LayoutHashOptions {
  /**
   * How far a rect may move, in CSS px, and pass.
   * Default 0.5. Styles always compare exactly, and a
   * hash compares exactly whatever this says.
   */
  readonly tolerancePx?: number;
}

/** One property of one node that differs past tolerance. */
export interface LayoutDifference {
  readonly id: string;
  /**
   * `rect.x`, `rect.y`, `rect.width`, `rect.height`, a
   * style name, or `node` when one side lacks the node.
   */
  readonly property: string;
  readonly expected: string;
  readonly received: string;
  /** Received minus expected, in CSS px, for a rect. */
  readonly delta?: number;
}

/** A layout readback: the hash, the nodes, and the time. */
export interface LayoutReadback {
  readonly hash: string;
  readonly nodes: readonly LayoutNodeSnapshot[];
  readonly measuredMs: number;
}

/** What a layout hash comparison found. */
export interface LayoutHashReport {
  readonly actualHash: string;
  readonly expectedHash: string;
  readonly pass: boolean;
  readonly nodeCount: number;
  readonly differingNodes: readonly string[];
  /** Every differing property, node by node. */
  readonly differences: readonly LayoutDifference[];
  /** The rect tolerance applied: 0 for a hash compare. */
  readonly tolerancePx: number;
  readonly measuredMs: number;
}

/** The slice of a page a layout read needs: one evaluate. */
export interface LayoutPage {
  evaluate<R, A = undefined>(
    fn: ((arg: A) => R) | string,
    arg?: A,
  ): Promise<Awaited<R>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLayoutPage(value: unknown): value is LayoutPage {
  return (
    isRecord(value) &&
    typeof value["evaluate"] === "function" &&
    !Array.isArray(value)
  );
}

function isLayoutSnapshot(value: unknown): value is LayoutSnapshot {
  return isRecord(value) && Array.isArray(value["nodes"]);
}

function roundRect(value: number, roundTo: number): string {
  return value.toFixed(roundTo);
}

function nodeFingerprint(
  node: LayoutNodeSnapshot,
  properties: readonly string[],
  roundTo: number,
): string {
  const rectText = `${roundRect(node.rect.x, roundTo)},${roundRect(
    node.rect.y,
    roundTo,
  )},${roundRect(node.rect.width, roundTo)},${roundRect(
    node.rect.height,
    roundTo,
  )}`;
  const sorted = [...properties].sort();
  const styleText = sorted
    .map((prop) => `${prop}=${node.styles[prop] ?? ""}`)
    .join(";");
  return `${node.id}|${rectText}|${styleText}`;
}

// Two nodes sharing an id would hash both but compare as one,
// so a drift on either could hide behind the other.
function assertUniqueIds(snapshot: LayoutSnapshot): void {
  const seen = new Set<string>();
  for (const node of snapshot.nodes) {
    if (seen.has(node.id))
      throw new Error(
        `plautus: two [data-parity] nodes share the id ${JSON.stringify(node.id)}`,
      );
    seen.add(node.id);
  }
}

function canonicalLayoutString(
  snapshot: LayoutSnapshot,
  options: LayoutHashOptions = {},
): string {
  assertUniqueIds(snapshot);
  const properties = options.properties ?? LAYOUT_HASH_PROPERTIES;
  const roundTo = options.roundTo ?? LAYOUT_HASH_ROUND_TO;
  const sorted = [...snapshot.nodes].sort((a, b) => a.id.localeCompare(b.id));
  return sorted
    .map((node) => nodeFingerprint(node, properties, roundTo))
    .join("\n");
}

/**
 * Hashes a snapshot's rects and curated styles with SHA-256
 * hex. Nodes are sorted by id and the rect is rounded, so
 * the hash is stable across runs and catches token drift
 * in spacing or color without decoding any PNG.
 */
export function hashLayoutSnapshot(
  snapshot: LayoutSnapshot,
  options: LayoutHashOptions = {},
): string {
  const text = canonicalLayoutString(snapshot, options);
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const RECT_KEYS = ["x", "y", "width", "height"] as const;

function toleranceOf(options: LayoutCompareOptions): number {
  const tolerance = options.tolerancePx ?? LAYOUT_TOLERANCE_PX;
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error(
      `plautus: tolerancePx must be a finite number of CSS px at or above 0, got ${String(tolerance)}`,
    );
  }
  return tolerance;
}

// A rect value prints at the hash's rounding, without trailing zeros,
// so 12.5 reads as 12.5 and 12 as 12.
function pxText(value: number, roundTo: number): string {
  return String(Number(value.toFixed(roundTo)));
}

function nodeDifferences(
  id: string,
  actual: LayoutNodeSnapshot | undefined,
  expected: LayoutNodeSnapshot | undefined,
  properties: readonly string[],
  roundTo: number,
  tolerancePx: number,
): LayoutDifference[] {
  if (actual === undefined || expected === undefined) {
    return [
      {
        id,
        property: "node",
        expected: expected === undefined ? "absent" : "present",
        received: actual === undefined ? "absent" : "present",
      },
    ];
  }
  const out: LayoutDifference[] = [];
  for (const key of RECT_KEYS) {
    // The delta rounds as the hash does, so noise the hash ignores
    // never fails a compare at tolerance 0.
    const delta = Number(
      (actual.rect[key] - expected.rect[key]).toFixed(roundTo),
    );
    if (Math.abs(delta) > tolerancePx) {
      out.push({
        id,
        property: `rect.${key}`,
        expected: pxText(expected.rect[key], roundTo),
        received: pxText(actual.rect[key], roundTo),
        delta,
      });
    }
  }
  for (const prop of properties) {
    const want = expected.styles[prop] ?? "";
    const got = actual.styles[prop] ?? "";
    if (want !== got) {
      out.push({ id, property: prop, expected: want, received: got });
    }
  }
  return out;
}

/**
 * Compares two snapshots node by node: each rect within
 * `tolerancePx` (default 0.5 CSS px), each curated style
 * exactly, and a node on one side only fails. The hashes
 * are reported too, but the per-node compare is the
 * verdict, so subpixel rounding passes while a token
 * drift names the node, the property, and both values.
 */
export function compareLayoutSnapshots(
  actual: LayoutSnapshot,
  expected: LayoutSnapshot,
  options: LayoutCompareOptions = {},
): LayoutHashReport {
  const started = performance.now();
  const tolerancePx = toleranceOf(options);
  const actualHash = hashLayoutSnapshot(actual, options);
  const expectedHash = hashLayoutSnapshot(expected, options);
  const properties = options.properties ?? LAYOUT_HASH_PROPERTIES;
  const roundTo = options.roundTo ?? LAYOUT_HASH_ROUND_TO;
  const actualById = new Map(actual.nodes.map((node) => [node.id, node]));
  const expectedById = new Map(expected.nodes.map((node) => [node.id, node]));
  const ids = new Set([...actualById.keys(), ...expectedById.keys()]);
  const differingNodes: string[] = [];
  const differences: LayoutDifference[] = [];
  for (const id of [...ids].sort()) {
    const found = nodeDifferences(
      id,
      actualById.get(id),
      expectedById.get(id),
      properties,
      roundTo,
      tolerancePx,
    );
    if (found.length > 0) {
      differingNodes.push(id);
      differences.push(...found);
    }
  }
  const measuredMs = performance.now() - started;
  return {
    actualHash,
    expectedHash,
    pass: differences.length === 0,
    nodeCount: actual.nodes.length,
    differingNodes,
    differences,
    tolerancePx,
    measuredMs,
  };
}

interface RawLayoutNode {
  readonly id: string;
  readonly rect: LayoutRect;
  readonly styles: Record<string, string>;
}

/**
 * Reads every `[data-parity]` node's rect and curated
 * styles in one evaluate, then hashes them. `measuredMs`
 * is the wall time from the evaluate to the hash, printed
 * by callers so the cost is measured, not guessed.
 */
export async function readLayout(
  page: LayoutPage,
  options: LayoutHashOptions = {},
): Promise<LayoutReadback> {
  const started = performance.now();
  const properties = options.properties ?? LAYOUT_HASH_PROPERTIES;
  const raw = await page.evaluate(
    (props: readonly string[]): RawLayoutNode[] => {
      const elements = Array.from(document.querySelectorAll("[data-parity]"));
      elements.sort((a, b) =>
        (a.getAttribute("data-parity") ?? "").localeCompare(
          b.getAttribute("data-parity") ?? "",
        ),
      );
      return elements.map((element) => {
        const id = element.getAttribute("data-parity") ?? "";
        // Page coordinates: the viewport rect plus the scroll, so a
        // scrolled page hashes the same as an unscrolled one.
        const rect = element.getBoundingClientRect();
        // eslint-disable-next-line typescript/consistent-type-assertions -- CSSStyleDeclaration is indexable at runtime; TS types miss custom names
        const computed = getComputedStyle(element) as unknown as Record<
          string,
          string
        >;
        const styles: Record<string, string> = {};
        for (const prop of props) {
          const direct = computed[prop];
          styles[prop] = typeof direct === "string" ? direct : "";
        }
        return {
          id,
          rect: {
            x: rect.x + window.scrollX,
            y: rect.y + window.scrollY,
            width: rect.width,
            height: rect.height,
          },
          styles,
        };
      });
    },
    [...properties],
  );
  const nodes: LayoutNodeSnapshot[] = raw.map((node) => ({
    id: node.id,
    rect: node.rect,
    styles: { ...node.styles },
  }));
  const snapshot: LayoutSnapshot = { nodes };
  const hash = hashLayoutSnapshot(snapshot, options);
  const measuredMs = performance.now() - started;
  return { hash, nodes, measuredMs };
}

const SIDES = ["Top", "Right", "Bottom", "Left"] as const;

// A token that pads a box changes four sides at once, and four lines
// for one change bury the rest of the message; the report's
// differences keep each side, so a caller still reads them.
function collapseSides(
  differences: readonly LayoutDifference[],
): LayoutDifference[] {
  const merged = new Set<LayoutDifference>();
  const lines: LayoutDifference[] = [];
  for (const difference of differences) {
    if (merged.has(difference)) continue;
    const shorthand = ["padding", "margin"].find(
      (name) => difference.property === `${name}Top`,
    );
    const sides = shorthand
      ? SIDES.map((side) =>
          differences.find(
            (other) =>
              other.id === difference.id &&
              other.property === `${shorthand}${side}`,
          ),
        )
      : [];
    if (
      shorthand &&
      sides.every(
        (side) =>
          side?.expected === difference.expected &&
          side.received === difference.received,
      )
    ) {
      for (const side of sides) if (side) merged.add(side);
      lines.push({ ...difference, property: shorthand });
    } else {
      lines.push(difference);
    }
  }
  return lines;
}

// A node's changes in the words a person uses, a line each: a box
// that moved or grew, then each style as `name before → after`. One
// node shows this many lines before a count, so one restyled block
// doesn't fill the screen.
const NODE_LINES = 6;
// The body stops adding nodes past this many lines, then counts the
// rest, so one broken token across a page doesn't bury the verdict.
const MESSAGE_LINES = 16;
// A row of cards one token moved would repeat one line per card, so
// nodes that all changed alike show the first in full and name
// the rest.
const ALIKE_NODES = 3;

function rectDelta(
  differences: readonly LayoutDifference[],
  property: "rect.x" | "rect.y" | "rect.width" | "rect.height",
): number {
  return differences.find((d) => d.property === property)?.delta ?? 0;
}

const px = (value: number) => `${sig(Math.abs(value))} px`;

function movedPart(dx: number, dy: number): string | undefined {
  const parts = [
    dx === 0 ? "" : `${px(dx)} ${dx > 0 ? "right" : "left"}`,
    dy === 0 ? "" : `${px(dy)} ${dy > 0 ? "down" : "up"}`,
  ].filter(Boolean);
  return parts.length === 0 ? undefined : `moved ${parts.join(", ")}`;
}

function sizedPart(dw: number, dh: number): string | undefined {
  if (dw === 0 && dh === 0) return undefined;
  if (dw !== 0 && dh !== 0 && Math.sign(dw) === Math.sign(dh)) {
    return `${dw > 0 ? "grew" : "shrank"} ${sig(Math.abs(dw))} × ${px(dh)}`;
  }
  return [
    dw === 0 ? "" : `${px(dw)} ${dw > 0 ? "wider" : "narrower"}`,
    dh === 0 ? "" : `${px(dh)} ${dh > 0 ? "taller" : "shorter"}`,
  ]
    .filter(Boolean)
    .join(", ");
}

// The unit prints once, `8 → 6 px`, and a color as hex, since that's
// how a stylesheet holds both.
function styleValues(
  property: string,
  before: string,
  after: string,
): readonly [string, string] {
  // A style the browser didn't report reads as unset, not as nothing.
  if (before === "" || after === "") {
    return [before || "unset", after ? cssLength(after) : "unset"];
  }
  if (/color/i.test(property)) return [cssColor(before), cssColor(after)];
  const unit = /^-?[\d.]+px$/;
  if (unit.test(before) && unit.test(after)) {
    return [before.slice(0, -2), cssLength(after)];
  }
  return [cssLength(before), cssLength(after)];
}

// A border color with no border to draw is the text color showing
// through `currentColor`, so it repeats the color line.
function drawsBorder(node: LayoutNodeSnapshot | undefined): boolean {
  const style = node?.styles["borderStyle"];
  const width = node?.styles["borderWidth"];
  return style !== "none" && style !== "" && width !== "0px";
}

interface NodeChange {
  readonly id: string;
  readonly parts: readonly string[];
  readonly presence?: "gone" | "new";
}

function nodeChanges(
  report: LayoutHashReport,
  received?: LayoutSnapshot,
): NodeChange[] {
  const byId = new Map<string, LayoutDifference[]>();
  for (const difference of collapseSides(report.differences)) {
    const list = byId.get(difference.id) ?? [];
    list.push(difference);
    byId.set(difference.id, list);
  }
  return [...byId].map(([id, differences]) => {
    const presence = differences.find((d) => d.property === "node");
    if (presence) {
      return {
        id,
        parts: [],
        presence: presence.received === "absent" ? "gone" : "new",
      };
    }
    const node = received?.nodes.find((n) => n.id === id);
    const styles = differences.filter(
      (d) =>
        !d.property.startsWith("rect.") &&
        (d.property !== "borderColor" || drawsBorder(node)),
    );
    const styleRows = styles.map((d) => {
      const [before, after] = styleValues(d.property, d.expected, d.received);
      return [cssName(d.property), before, after] as const;
    });
    const parts = [
      sizedPart(
        rectDelta(differences, "rect.width"),
        rectDelta(differences, "rect.height"),
      ),
      movedPart(
        rectDelta(differences, "rect.x"),
        rectDelta(differences, "rect.y"),
      ),
      ...styleRows.map(
        ([name, before, after]) => `${name} ${before} → ${after}`,
      ),
    ].filter((part): part is string => part !== undefined && part !== "");
    return { id, parts };
  });
}

function nodeLines(change: NodeChange): [string, string][] {
  if (change.presence !== undefined) return [[change.id, change.presence]];
  const shown =
    change.parts.length > NODE_LINES
      ? [
          ...change.parts.slice(0, NODE_LINES - 1),
          `and ${change.parts.length - NODE_LINES + 1} more`,
        ]
      : change.parts;
  return shown.map((part, i) => [i === 0 ? change.id : "", part]);
}

function paintLine(
  paint: Paint,
  [name, text]: readonly [string, string],
): readonly [string, string] {
  if (text === "gone") return [name, paint.bad(text)];
  if (text === "new") return [name, paint.good(text)];
  const quiet = text.startsWith("and ") || text === "the same";
  return [name, quiet ? paint.dim(text) : text];
}

// The lines and whether any node was left out, so the footer can point
// at the whole received layout.
function changeLines(
  paint: Paint,
  changes: readonly NodeChange[],
): { readonly lines: string[]; readonly cut: boolean } {
  const [first] = changes;
  const key = (change: NodeChange) =>
    `${change.presence ?? ""}${change.parts.join("\n")}`;
  const rows: [string, string][] = [];
  let cut = false;
  if (
    first !== undefined &&
    first.presence === undefined &&
    changes.length > ALIKE_NODES &&
    changes.every((change) => key(change) === key(first))
  ) {
    rows.push(...nodeLines(first));
    for (const change of changes.slice(1, ALIKE_NODES)) {
      rows.push([change.id, "the same"]);
    }
    rows.push(["", `and ${changes.length - ALIKE_NODES} more, the same`]);
  } else {
    let left = 0;
    for (const change of changes) {
      const lines = nodeLines(change);
      // Reserved, so the count still fits within the budget.
      const room =
        left === changes.length - 1 ? MESSAGE_LINES : MESSAGE_LINES - 1;
      if (rows.length > 0 && rows.length + lines.length > room) break;
      rows.push(...lines);
      left++;
    }
    if (left < changes.length) {
      cut = true;
      const rest = changes.length - left;
      rows.push(["", `and ${rest} more ${rest === 1 ? "node" : "nodes"}`]);
    }
  }
  return {
    lines: nameRows(
      paint,
      rows.map((row) => paintLine(paint, row)),
    ),
    cut,
  };
}

function snapshotMessage(
  report: LayoutHashReport,
  hint: string,
  received?: LayoutSnapshot,
  footer: readonly string[] = [],
  artifact?: string,
): string {
  const paint = messagePaint();
  if (report.pass) {
    return failureMessage(
      hint,
      {
        mark: "pass",
        verdict: "Layout matches",
        qualifier: `${report.nodeCount} nodes, rects within ${sig(report.tolerancePx)} px`,
      },
      paint,
    );
  }
  const changes = nodeChanges(report, received);
  const { lines, cut } = changeLines(paint, changes);
  const gone = changes.filter((c) => c.presence === "gone").length;
  const added = changes.filter((c) => c.presence === "new").length;
  const presence = [gone ? `${gone} gone` : "", added ? `${added} new` : ""]
    .filter(Boolean)
    .join(", ");
  return failureMessage(
    hint,
    {
      // A gone node isn't in the received count, and a node that
      // changed has to be one of the nodes counted.
      verdict: `${changes.length} of ${report.nodeCount + gone} nodes changed`,
      ...(presence && { qualifier: presence }),
      body: lines,
      footer: cut && artifact ? [`see ${artifact}`, ...footer] : footer,
    },
    paint,
  );
}

// A hash is one digest of every rect and style, so it holds only to
// identity: it can't carry a tolerance or say which node moved.
function hashMessage(report: LayoutHashReport, hint: string): string {
  if (report.pass) {
    return failureMessage(hint, {
      mark: "pass",
      verdict: "Hash matches",
      qualifier: `${report.nodeCount} nodes`,
    });
  }
  return failureMessage(hint, {
    verdict: `Hash changed: ${report.expectedHash.slice(0, 8)} → ${report.actualHash.slice(0, 8)}`,
    qualifier: "a hash holds exactly",
    footer:
      "a hash can't say which node moved; compare against a snapshot, or { name }",
  });
}

function layoutError(hint: string, reason: string): string {
  return failureMessage(hint, {
    verdict: "Couldn't read the layout",
    body: [`  ${reason.replace(/^plautus: /, "")}`],
  });
}

// A page with no [data-parity] node would hold an empty layout to an
// empty one and pass by checking nothing.
function emptyLayout(hint: string, received: unknown): MatcherReturnType {
  return {
    pass: false,
    name: "toMatchLayoutHash",
    actual: received,
    expected: "[data-parity] nodes",
    message: () =>
      failureMessage(hint, {
        verdict: "No [data-parity] nodes on the page",
        footer: 'mark what to hold: <article data-parity="card">',
      }),
  };
}

function hashResult(
  hint: string,
  actualHash: string,
  expectedHex: string,
  nodeCount: number,
  measuredMs: number,
): MatcherReturnType {
  const pass = actualHash === expectedHex;
  const report: LayoutHashReport = {
    actualHash,
    expectedHash: expectedHex,
    pass,
    nodeCount,
    differingNodes: pass ? [] : ["*"],
    differences: [],
    tolerancePx: 0,
    measuredMs,
  };
  return {
    pass,
    name: "toMatchLayoutHash",
    expected: expectedHex,
    actual: actualHash,
    message: () => hashMessage(report, hint),
  };
}

function snapshotResult(
  hint: string,
  report: LayoutHashReport,
  received?: LayoutSnapshot,
  footer?: readonly string[],
  artifact?: string,
): MatcherReturnType {
  return {
    pass: report.pass,
    name: "toMatchLayoutHash",
    expected: report.expectedHash,
    actual: report.actualHash,
    message: () => snapshotMessage(report, hint, received, footer, artifact),
  };
}

function expectedHash(
  expected: string | LayoutSnapshot,
  options: LayoutHashOptions,
): string {
  return typeof expected === "string"
    ? expected
    : hashLayoutSnapshot(expected, options);
}

// A hash string carries no nodes, so it can only hold the read to
// identity; a snapshot carries rects, so it can tolerate subpixels.
function matchInline(
  hint: string,
  snapshot: LayoutSnapshot,
  expected: string | LayoutSnapshot,
  options: LayoutCompareOptions,
  readMs: number,
  readHash?: string,
): MatcherReturnType {
  if (snapshot.nodes.length === 0) return emptyLayout(hint, snapshot);
  if (typeof expected === "string") {
    const started = performance.now();
    const actualHash = readHash ?? hashLayoutSnapshot(snapshot, options);
    const measuredMs = readMs + performance.now() - started;
    return hashResult(
      hint,
      actualHash,
      expected,
      snapshot.nodes.length,
      measuredMs,
    );
  }
  const report = compareLayoutSnapshots(snapshot, expected, options);
  return snapshotResult(
    hint,
    { ...report, measuredMs: report.measuredMs + readMs },
    snapshot,
  );
}

// A layout baseline is the snapshot's JSON, nodes sorted by id, so a
// diff between two commits reads one node at a time.
function layoutJson(snapshot: LayoutSnapshot): Uint8Array {
  const nodes = [...snapshot.nodes].sort((a, b) => a.id.localeCompare(b.id));
  return new TextEncoder().encode(
    `${JSON.stringify({ nodes }, undefined, 2)}\n`,
  );
}

function parseLayoutJson(bytes: Uint8Array, path: string): LayoutSnapshot {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isLayoutSnapshot(parsed)) {
    throw new Error(`plautus: ${path} holds no layout nodes`);
  }
  return parsed;
}

// Compared node by node, not by hash alone, so a mismatch names the
// boxes that moved; the received JSON lands in the artifacts directory
// for a diff against the baseline.
function matchNamedLayout(
  hint: string,
  snapshot: LayoutSnapshot,
  name: string,
  options: LayoutCompareOptions & BaselineOptions,
  readMs: number,
): MatcherReturnType {
  if (snapshot.nodes.length === 0) return emptyLayout(hint, snapshot);
  const received = layoutJson(snapshot);
  try {
    const state = settleBaseline(
      name,
      "layout",
      received,
      options,
      (previous) => {
        const before = parseLayoutJson(previous, "the baseline");
        const changed = compareLayoutSnapshots(snapshot, before, options);
        const n = changed.differingNodes.length;
        return `${n} ${n === 1 ? "node" : "nodes"} changed`;
      },
    );
    if (state.status !== "stored") {
      const settled = state;
      return {
        pass: settled.status === "written",
        name: "toMatchLayoutHash",
        expected: settled.path,
        actual: snapshot,
        message: () => failureMessage(hint, baselineFailure(settled)),
      };
    }
    const expected = parseLayoutJson(state.bytes, state.path);
    const compared = compareLayoutSnapshots(snapshot, expected, options);
    const report = { ...compared, measuredMs: compared.measuredMs + readMs };
    if (!report.pass) writeFileAtomic(state.artifactPath, received);
    return snapshotResult(
      hint,
      report,
      snapshot,
      [ACCEPT],
      shownPath(state.artifactPath),
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      pass: false,
      name: "toMatchLayoutHash",
      expected: name,
      actual: snapshot,
      message: () => layoutError(hint, reason),
    };
  }
}

function toMatchLayoutNamed(
  hint: string,
  received: unknown,
  name: string,
  options: LayoutCompareOptions & BaselineOptions,
): MatcherReturnType | Promise<MatcherReturnType> {
  if (isLayoutPage(received)) {
    return readLayout(received, options).then(
      (readback) =>
        matchNamedLayout(
          hint,
          { nodes: readback.nodes },
          name,
          options,
          readback.measuredMs,
        ),
      (error: unknown): MatcherReturnType => {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          pass: false,
          name: "toMatchLayoutHash",
          actual: received,
          expected: name,
          message: () => layoutError(hint, reason),
        };
      },
    );
  }
  if (isLayoutSnapshot(received)) {
    return matchNamedLayout(hint, received, name, options, 0);
  }
  return {
    pass: false,
    name: "toMatchLayoutHash",
    actual: received,
    expected: name,
    message: () =>
      layoutError(
        hint,
        "a named layout baseline stores nodes, so it takes a page or a snapshot",
      ),
  };
}

function toMatchLayoutHash(
  this: ExpectMatcherState,
  received: unknown,
  expected: string | LayoutSnapshot | NamedBaseline,
  options: LayoutCompareOptions & BaselineOptions = {},
): MatcherReturnType | Promise<MatcherReturnType> {
  const hint = this.utils.matcherHint(
    "toMatchLayoutHash",
    "received",
    "expected",
    { isNot: this.isNot },
  );
  if (isNamedBaseline(expected)) {
    return toMatchLayoutNamed(hint, received, expected.name, options);
  }
  if (typeof expected !== "string" && !isLayoutSnapshot(expected)) {
    return {
      pass: false,
      name: "toMatchLayoutHash",
      actual: received,
      expected,
      message: () =>
        layoutError(
          hint,
          "toMatchLayoutHash holds a page or snapshot to a hash, snapshot, or { name }",
        ),
    };
  }
  if (isLayoutPage(received)) {
    const hintName = this.utils.matcherHint(
      "toMatchLayoutHash",
      "received",
      "hash",
      { isNot: this.isNot },
    );
    return readLayout(received, options).then(
      (readback): MatcherReturnType =>
        matchInline(
          hint,
          { nodes: readback.nodes },
          expected,
          options,
          readback.measuredMs,
          readback.hash,
        ),
      (error: unknown): MatcherReturnType => {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          pass: false,
          name: "toMatchLayoutHash",
          actual: received,
          expected,
          message: () => layoutError(hintName, reason),
        };
      },
    );
  }
  if (isLayoutSnapshot(received)) {
    return matchInline(hint, received, expected, options, 0);
  }
  if (typeof received === "string") {
    return hashResult(hint, received, expectedHash(expected, options), 0, 0);
  }
  return {
    pass: false,
    name: "toMatchLayoutHash",
    actual: received,
    expected,
    message: () =>
      layoutError(
        hint,
        "toMatchLayoutHash holds a page or snapshot to a hash, snapshot, or { name }",
      ),
  };
}

// index.ts spreads these into `matchers`, so a test extends with one
// object.
// The layout matchers for `expect.extend`. Extend
// `statius`'s `expect` with them to get
// `toMatchLayoutHash`: a page or snapshot against an
// expected hash, snapshot, or `{ name }` baseline on disk.
// A hash holds to identity; a snapshot holds each rect
// within `tolerancePx` and each style exactly, and its
// message names every differing node and property.
export const layoutMatchers: {
  readonly toMatchLayoutHash: typeof toMatchLayoutHash;
} = { toMatchLayoutHash };
