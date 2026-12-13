// The one module that reads the environment (code.md, Determinism),
// so a test can set what it returns.

export function processEnv(): Readonly<Record<string, string | undefined>> {
  // eslint-disable-next-line no-restricted-properties -- the one env reader
  return process.env;
}
