/**
 * Which failure it is, stable across releases: a code is never reused
 * for another meaning, and `--json` prints it as `error.code`.
 */
export type PlautusErrorCode =
  /** An option, command or value plautus doesn't take, or one missing. */
  | "PL_USAGE"
  /** The config didn't load, or has a bad key or value. */
  | "PL_CONFIG"
  /** The browser didn't start, or statius or axe-core isn't there. */
  | "PL_UNSUPPORTED"
  /** A URL didn't answer, or a page couldn't be checked. */
  | "PL_INPUT"
  /** A failure plautus didn't anticipate: a bug. */
  | "PL_INTERNAL";

/**
 * What a caller does about an error, one kind per code: `usage`, fix
 * the command; `config`, fix the config; `browser`, install statius
 * or a browser, or check the page; `input`, pass another URL;
 * `other`, report it.
 */
export type PlautusErrorKind =
  "usage" | "config" | "browser" | "input" | "other";

const KIND_BY_CODE = {
  PL_USAGE: "usage",
  PL_CONFIG: "config",
  PL_UNSUPPORTED: "browser",
  PL_INPUT: "input",
  PL_INTERNAL: "other",
} as const satisfies Record<PlautusErrorCode, PlautusErrorKind>;

/**
 * An error plautus names: its `code` says which failure, its `kind`
 * what to do. The CLI reports any other error as `PL_INTERNAL`.
 */
export class PlautusError extends Error {
  readonly code: PlautusErrorCode;
  readonly kind: PlautusErrorKind;

  constructor(code: PlautusErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PlautusError";
    this.code = code;
    this.kind = KIND_BY_CODE[code];
  }
}

/**
 * Returns `error` when it is a PlautusError, else wraps it as
 * `PL_INTERNAL` with the original as its `cause`, so a caller handles
 * one type.
 */
export function toPlautusError(error: unknown): PlautusError {
  if (error instanceof PlautusError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new PlautusError("PL_INTERNAL", `plautus: ${message}`, {
    cause: error,
  });
}
