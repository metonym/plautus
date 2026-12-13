// Parity host page: the mode a parity file runs on. A thin
// wrapper over `hostMode` with the parity fixture mapper;
// it loads `hostMode` lazily so importing the package
// needs no browser.

import type { HostFixture, HostOptions, Mode } from "statius";

export interface ParityOptions {
  readonly page?: string;
  readonly fixture?: (url: string) => HostFixture | null;
}

function defaultFixture(url: string): HostFixture | null {
  const match = /^\/([\w-]+)\.html(\?.*)?$/.exec(url);
  if (!match) return null;
  const name = match[1] ?? "";
  return { name, search: match[2] ?? "" };
}

/**
 * Returns a mode for `createTest` that runs the file's tests on
 * one host page, mounting the parity fixture `goto` names.
 */
export function parityMode(options: ParityOptions = {}): Mode {
  const hostOptions: HostOptions = {
    page: options.page ?? "/parity.html",
    fixture: options.fixture ?? defaultFixture,
  };
  let inner: Mode | undefined;
  return {
    async setup(use, session) {
      const { hostMode } = await import("statius");
      inner = hostMode(hostOptions);
      return inner.setup(use, session);
    },
    async teardown(page) {
      await inner?.teardown(page);
    },
    async dispose() {
      await inner?.dispose();
      inner = undefined;
    },
  };
}
