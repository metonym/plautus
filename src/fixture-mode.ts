// Fixture host page: the mode a fixture test runs on. A thin
// wrapper over `hostMode` with the fixture mapper;
// it loads `hostMode` lazily so importing the package
// needs no browser. The host and mode shapes are declared
// here, as statius declares them, so this package needs no
// statius types; the type tests hold them against statius's own.

/** A fixture a `goto` URL names. */
export interface HostFixture {
  readonly name: string;
  /** Its query string, `?a=1`, or "". */
  readonly search?: string;
}

export interface HostOptions {
  /** The host page's path under the base URL, as `/host.html`. */
  readonly page: string;
  /** The fixture `goto(url)` mounts, or null to load `url` as a page. */
  fixture(url: string): HostFixture | null;
}

/**
 * The shape `createTest` consumes from a mode. The page and
 * context `setup` returns are statius's own at run time; they
 * read `never` here so this shape assigns to statius's `Mode`
 * without naming its `Page` class, and the type test proves it.
 */
export interface Mode {
  setup(
    use: unknown,
    session: unknown,
  ): Promise<{
    readonly page: never;
    readonly context: never;
  }>;
  teardown(page: unknown): Promise<void>;
  /** Closes what the mode kept for the file, before its browser goes. */
  dispose(): Promise<void>;
}

/** Options for `fixtureMode`. */
export interface FixtureModeOptions {
  /** The host page's path under the base URL. Default `/host.html`. */
  readonly page?: string;
  /**
   * The fixture a `goto` URL names, or null to load the URL as a page.
   * Default: `/<name>.html` and its query string.
   */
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
 * one host page, mounting the fixture `goto` names: `/card.html?x=1`
 * mounts `card` with `?x=1`, so one page load serves every test.
 */
export function fixtureMode(options: FixtureModeOptions = {}): Mode {
  const hostOptions: HostOptions = {
    page: options.page ?? "/host.html",
    fixture: options.fixture ?? defaultFixture,
  };
  let inner: Mode | undefined;
  return {
    async setup(use, session) {
      const { hostMode } = await import("statius");
      // eslint-disable-next-line typescript/consistent-type-assertions -- statius's Mode is this shape with its Page types; the type test holds the match
      inner = hostMode(hostOptions) as unknown as Mode;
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
