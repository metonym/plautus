// The contract a matcher given to `expect.extend` is called under:
// statius's matcher state and return, derived from `bun:test` as
// statius derives them, so this package needs no statius types.
// The type tests hold these against statius's own, so a change
// on either side fails the check instead of drifting.

import type { CustomMatcher as BunMatcher } from "bun:test";

type BunMatcherContext = ThisParameterType<BunMatcher<unknown, unknown[]>>;

/** What statius's `expect` hands a matcher as `this`. */
export interface ExpectMatcherState {
  readonly isNot: boolean;
  readonly promise: string;
  readonly utils: BunMatcherContext["utils"];
  /** The timeout of the `expect` that called the matcher. */
  readonly timeout: number;
}

/** What a matcher given to `expect.extend` returns. */
export interface MatcherReturnType {
  readonly pass: boolean;
  readonly message: () => string;
  readonly name?: string;
  readonly expected?: unknown;
  readonly actual?: unknown;
  readonly log?: readonly string[];
}
