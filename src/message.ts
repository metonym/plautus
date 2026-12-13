// How every plautus matcher words a failure, so they all read alike: a
// verdict with its count, one line per thing that failed, then one dim
// footer that names the file to open or the next step. Color only on a
// terminal no coding agent reads, through the shared terminal module.

import { processEnv } from "./env.ts";
import {
  aligned,
  createPaint,
  isAgent,
  type Paint,
  PLAIN,
  SEPARATOR,
  wantsColor,
} from "./terminal.ts";

export type { Paint } from "./terminal.ts";

/** One failure, as a matcher's message prints it. */
export interface Failure {
  /** What failed, with its count: `3 of 3 nodes changed`. */
  readonly verdict: string;
  /** A dim aside after the verdict: `none allowed`. */
  readonly qualifier?: string;
  /** The lines under it, each already indented. */
  readonly body?: readonly string[];
  /** Dim lines last: the file to open, or what to run next. */
  readonly footer?: string | readonly string[];
  /** `pass` for a `.not` that failed on a match. */
  readonly mark?: "fail" | "pass";
}

// Bun prints a matcher's message on the test's stdout, so color follows
// stdout; a stream that isn't a terminal, or an agent, gets plain text.
export function messagePaint(
  stream: { readonly isTTY?: boolean } = process.stdout,
): Paint {
  const env = processEnv();
  return wantsColor(undefined, stream.isTTY === true, env, isAgent(env))
    ? createPaint()
    : PLAIN;
}

export function failureMessage(
  hint: string,
  failure: Failure,
  paint: Paint = messagePaint(),
): string {
  const mark = failure.mark === "pass" ? paint.good("✓") : paint.bad("✗");
  const qualifier =
    failure.qualifier === undefined
      ? ""
      : paint.dim(`${SEPARATOR}${failure.qualifier}`);
  const lines = [hint, `${mark} ${failure.verdict}${qualifier}`];
  if (failure.body !== undefined && failure.body.length > 0) {
    lines.push("", ...failure.body);
  }
  const footer =
    typeof failure.footer === "string" ? [failure.footer] : failure.footer;
  if (footer !== undefined && footer.length > 0) {
    lines.push("", ...footer.map((line) => `  ${paint.dim(line)}`));
  }
  return lines.join("\n");
}

export const joinParts = (paint: Paint, parts: readonly string[]): string =>
  parts.join(paint.dim(SEPARATOR));

export const nameRows = (
  paint: Paint,
  rows: readonly (readonly [string, string])[],
): string[] => aligned(rows.map(([name, text]) => [paint.bold(name), text]));

// Three significant figures carry a change without false precision.
export const sig = (value: number): string =>
  String(Number(value.toPrecision(3)));

export const count = (value: number): string => value.toLocaleString("en-US");

// Two decimals under 10%, since a small share is the one that matters.
export const percent = (share: number): string =>
  share >= 10 || share === 0 ? `${sig(share)}%` : `${share.toFixed(2)}%`;

// Opaque rgb reads as hex, as a stylesheet holds it; anything else
// as given.
export function cssColor(value: string): string {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(
    value.trim(),
  );
  if (match === null) return value;
  const [, r, g, b, alpha] = match;
  if (alpha !== undefined && Number(alpha) !== 1) return value;
  const hex = [r, g, b]
    .map((channel) => Number(channel).toString(16).padStart(2, "0"))
    .join("");
  return `#${hex}`;
}

// A space before the unit, so the number reads apart from it.
export const cssLength = (value: string): string =>
  value.replace(/(\d)px\b/g, "$1 px");

// Kebab case, since the reader searches their stylesheet for the name.
export const cssName = (name: string): string =>
  name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
