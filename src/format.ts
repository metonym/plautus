// The three output formats every command returns, so main.ts picks
// one without the command knowing which.

import type { Paint } from "./terminal.ts";

export type Format = "human" | "agent" | "json";

export const SCHEMA_VERSION = 1;

export interface Outcome {
  exitCode: 0 | 1;
  json: {
    schemaVersion: number;
    ok: boolean;
    command: string;
    [field: string]: unknown;
  };
  text(format: "human" | "agent", paint: Paint): string;
}
