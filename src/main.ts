import { version } from "../package.json";
import { type Args, commandIn, formatIn, FORMATS, parseArgs } from "./args.ts";
import { processEnv } from "./env.ts";
import { PlautusError, toPlautusError } from "./errors.ts";
import type { Format, Outcome } from "./format.ts";
import { didYouMean } from "./suggest.ts";
import type { Paint } from "./terminal.ts";

// Only the parser loads before the arguments are read: the version
// needs nothing else, the help and a usage error the terminal
// module, and each command its own modules, imported when it runs.

interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  isTerminal?: boolean;
  stderrIsTerminal?: boolean;
  stdoutColumns?: () => number | undefined;
}

// The forced color from argv even when the rest doesn't parse, so a
// usage error honors --no-color.
const forcedIn = (argv: readonly string[]): boolean | undefined =>
  argv.includes("--no-color")
    ? false
    : argv.includes("--color")
      ? true
      : undefined;

// The prefix that names the command in red, and the pointer to
// --help in gray, so the problem stands out from the advice.
const ERROR_PREFIX = /^(plautus[^:]*:)/;
const ERROR_POINTER = /(; see plautus[^;]*--help)$/;
const paintError = (message: string, paint: Paint) =>
  message
    .replace(ERROR_PREFIX, (prefix) => paint.bad(prefix))
    .replace(ERROR_POINTER, (pointer) => paint.dim(pointer));

async function printError(
  error: PlautusError,
  format: Format | undefined,
  io: Io,
  paint: Paint,
): Promise<void> {
  if (format === "json") {
    const { SCHEMA_VERSION } = await import("./format.ts");
    io.stdout(
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        ok: false,
        error: { kind: error.kind, code: error.code, message: error.message },
      }),
    );
  } else {
    io.stderr(
      format === "agent" ? error.message : paintError(error.message, paint),
    );
  }
}

async function outcomeWhy(args: Args): Promise<Outcome> {
  const [{ RULES }, { SCHEMA_VERSION }, { CLEAN_PRINCIPLE }] =
    await Promise.all([
      import("./rules.ts"),
      import("./format.ts"),
      import("./watch.ts"),
    ]);
  const input = args.positionals[0];
  if (input === undefined || args.positionals.length !== 1) {
    throw new PlautusError(
      "PL_USAGE",
      "plautus why: takes one rule name; see plautus why --help",
    );
  }
  // `clean` is no rule `toHold` takes, but `check --clean` files its
  // problems under it, so a finding's rule always explains.
  const entries = [
    ...Object.entries(RULES),
    ["clean", CLEAN_PRINCIPLE] as const,
  ];
  const found = entries.find(([name]) => name === input);
  if (found === undefined) {
    const choices = entries.map(([name]) => name);
    throw new PlautusError(
      "PL_USAGE",
      `plautus why: unknown rule ${JSON.stringify(input)}${didYouMean(input, choices)}; see plautus why --help`,
    );
  }
  const [rule, entry] = found;
  const matcher =
    rule === "clean" ? "toBeClean()" : `toHold(${JSON.stringify(rule)})`;
  const principle = {
    name: entry.name,
    principle: entry.principle,
    source: entry.source,
    why: entry.why,
  };
  return {
    exitCode: 0,
    json: {
      schemaVersion: SCHEMA_VERSION,
      ok: true,
      command: "why",
      rule,
      matcher,
      principle,
    },
    text: (format, paint) =>
      format === "human"
        ? `${paint.bold(matcher)}${paint.dim(` · ${entry.name} (${entry.principle})`)}\n\n  ${entry.why}\n  Source: ${entry.source}`
        : `${rule} ${matcher}: ${entry.why} Source: ${entry.source}`,
  };
}

// Takes the arguments after the binary; `io`, `env` and `cwd` are
// parameters so a test runs it in-process.
export async function main(
  argv: readonly string[],
  io: Io = {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    isTerminal: process.stdout.isTTY === true,
    stderrIsTerminal: process.stderr.isTTY === true,
    stdoutColumns: () => process.stdout.columns,
  },
  env: Readonly<Record<string, string | undefined>> = processEnv(),
  cwd: string = process.cwd(),
): Promise<0 | 1 | 2> {
  let args: Args | undefined;
  let parseError: unknown;
  try {
    args = parseArgs(argv);
  } catch (error) {
    parseError = error;
  }
  if (args?.version === true && !args.help) {
    io.stdout(version);
    return 0;
  }
  const { createPaint, fitTerminal, isAgent, PLAIN, wantsColor } =
    await import("./terminal.ts");
  const errorPaint = wantsColor(
    forcedIn(argv),
    io.stderrIsTerminal === true,
    env,
    isAgent(env),
  )
    ? createPaint()
    : PLAIN;
  if (args === undefined) {
    await printError(
      toPlautusError(parseError),
      formatIn(argv),
      io,
      errorPaint,
    );
    return 2;
  }
  const outPaint = wantsColor(
    args.color,
    io.isTerminal === true,
    env,
    isAgent(env),
  )
    ? createPaint()
    : PLAIN;
  if (args.help) {
    const { helpText } = await import("./help.ts");
    io.stdout(
      fitTerminal(
        helpText(commandIn(argv), outPaint),
        io.isTerminal === true,
        io.stdoutColumns?.(),
      ),
    );
    return 0;
  }
  const { defaultFormat } = await import("./agent.ts");
  let format = args.format;
  if (format === undefined) {
    const chosen = defaultFormat(env, FORMATS);
    if ("error" in chosen) {
      io.stderr(chosen.error);
      return 2;
    }
    format = chosen.format;
    if (chosen.notice !== undefined) io.stderr(chosen.notice);
  }

  let outcome: Outcome;
  try {
    if (args.command === "why") {
      outcome = await outcomeWhy(args);
    } else {
      const [{ loadConfig }, { runCheck }] = await Promise.all([
        import("./load-config.ts"),
        import("./check.ts"),
      ]);
      const config = await loadConfig(args.config, cwd, args.preset);
      outcome = await runCheck(args, config);
    }
  } catch (error) {
    await printError(toPlautusError(error), format, io, errorPaint);
    return 2;
  }
  // Color is for the human format only: the agent format and JSON
  // are read by programs.
  io.stdout(
    format === "json"
      ? JSON.stringify(outcome.json)
      : format === "human"
        ? fitTerminal(
            outcome.text(format, outPaint),
            io.isTerminal === true,
            io.stdoutColumns?.(),
          )
        : outcome.text(format, PLAIN),
  );
  return outcome.exitCode;
}
