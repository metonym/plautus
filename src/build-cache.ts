// Build cache for the native helpers: the C diff library and the
// Swift renderer. Each build lands in a per-user directory, never a
// shared temp name another user could plant first, and is written
// under a private temporary name, then renamed into place. A rename
// is atomic, so a second worker sees no file or a whole file, never
// one a compiler is still writing.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { processEnv } from "./env.ts";

// Per user, so no other account can plant a build before ours:
// `$XDG_CACHE_HOME/plautus/<name>`, else `~/.cache/...`.
export function buildCacheDir(name: string): string {
  const xdg = processEnv()["XDG_CACHE_HOME"];
  const root =
    xdg !== undefined && xdg !== "" ? xdg : join(homedir(), ".cache");
  return join(root, "plautus", name);
}

// A fresh directory beside the target, so two writers never share
// a temporary name and the rename stays on one filesystem.
function temporaryPath(target: string): string {
  const dir = mkdtempSync(join(dirname(target), ".build-"));
  return join(dir, basename(target));
}

function settle(temporary: string, target: string, built: boolean): boolean {
  if (built && existsSync(temporary)) renameSync(temporary, target);
  rmSync(dirname(temporary), { recursive: true, force: true });
  return existsSync(target);
}

// Returns at once when the target exists; else the build writes a
// temporary path that is renamed into place whole.
export function buildOnce(
  target: string,
  build: (temporary: string) => boolean,
): boolean {
  if (existsSync(target)) return true;
  mkdirSync(dirname(target), { recursive: true });
  const temporary = temporaryPath(target);
  let built = false;
  try {
    built = build(temporary);
  } finally {
    built = settle(temporary, target, built);
  }
  return built;
}

export async function buildOnceAsync(
  target: string,
  build: (temporary: string) => Promise<boolean>,
): Promise<boolean> {
  if (existsSync(target)) return true;
  mkdirSync(dirname(target), { recursive: true });
  const temporary = temporaryPath(target);
  let built = false;
  try {
    built = await build(temporary);
  } finally {
    built = settle(temporary, target, built);
  }
  return built;
}
