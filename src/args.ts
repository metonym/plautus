import { PlautusError } from "./errors.ts";
import type { Format } from "./format.ts";
import { didYouMean } from "./suggest.ts";

// The values a flag takes live here, with the parser, so a start that
// only parses, as --help and --version, loads no browser code.
export const FORMATS: readonly Format[] = ["human", "agent", "json"];

const COMMANDS = ["check", "why"] as const;

export type Command = (typeof COMMANDS)[number];

const BROWSERS = ["chromium", "webkit"] as const;
type BrowserName = (typeof BROWSERS)[number];

const ALL: readonly Command[] = COMMANDS;
const CHECK: readonly Command[] = ["check"];

interface FlagSpec {
  readonly type: "boolean" | "string" | "multi";
  readonly commands: readonly Command[];
}

const BASELINE_NAME = /^[\w-][\w.-]*$/;

const FLAGS = new Map<string, FlagSpec>([
  ["help", { type: "boolean", commands: ALL }],
  ["version", { type: "boolean", commands: ALL }],
  ["json", { type: "boolean", commands: ALL }],
  ["format", { type: "string", commands: ALL }],
  ["config", { type: "string", commands: ALL }],
  ["color", { type: "boolean", commands: ALL }],
  ["no-color", { type: "boolean", commands: ALL }],
  ["browser", { type: "string", commands: CHECK }],
  ["rule", { type: "multi", commands: CHECK }],
  ["sweep", { type: "multi", commands: CHECK }],
  ["axe", { type: "boolean", commands: CHECK }],
  ["no-daemon", { type: "boolean", commands: CHECK }],
  ["baseline", { type: "string", commands: CHECK }],
  ["update", { type: "boolean", commands: CHECK }],
  ["budget", { type: "string", commands: CHECK }],
  ["cls", { type: "string", commands: CHECK }],
  ["clean", { type: "boolean", commands: CHECK }],
  ["report", { type: "string", commands: CHECK }],
  ["preset", { type: "string", commands: CHECK }],
]);

const SHORT = new Map([
  ["-h", "help"],
  ["-v", "version"],
]);

const FLAG_NAMES = [...FLAGS.keys()].map((name) => `--${name}`);

export interface Args {
  command: Command | undefined;
  help: boolean;
  version: boolean;
  // Undefined when no flag names one, so the agent default can apply.
  format: Format | undefined;
  config: string | undefined;
  // Undefined unless a flag forces color on or off.
  color: boolean | undefined;
  positionals: string[];
  browser: BrowserName | undefined;
  // Repeatable flags, in the order given.
  rules: string[];
  sweeps: string[];
  axe: boolean;
  daemon: boolean;
  baseline: string | undefined;
  updateBaseline: boolean;
  budget: number | undefined;
  cls: number | undefined;
  // Undefined unless a flag names it, so `--clean=false` can turn off
  // the config's.
  clean: boolean | undefined;
  report: string | undefined;
  preset: string | undefined;
}

const isOneOf = <T extends string>(
  options: readonly T[],
  value: string,
): value is T => options.some((option) => option === value);

// The argument after a flag, unless it's a flag too, so `--rule --help`
// is a missing value and still help.
function valueAfter(argv: readonly string[], i: number): string | undefined {
  const next = argv[i + 1];
  if (next === undefined || next.startsWith("--") || SHORT.has(next))
    return undefined;
  return next;
}

// The command named in `argv`, if any, for an error raised before the
// rest parses, so it can say which command it's about.
export function commandIn(argv: readonly string[]): Command | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (isOneOf(COMMANDS, arg)) return arg;
    const spec = arg.startsWith("--") ? FLAGS.get(arg.slice(2)) : undefined;
    const takesValue = spec !== undefined && spec.type !== "boolean";
    if (takesValue && valueAfter(argv, i) !== undefined) i++;
  }
  return undefined;
}

function usage(command: Command | undefined, message: string): PlautusError {
  const where = command === undefined ? "plautus" : `plautus ${command}`;
  return new PlautusError(
    "PL_USAGE",
    `${where}: ${message}; see ${where} --help`,
  );
}

function parseBoolean(value: string): boolean | undefined {
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

// Flags in any position, as `--flag value` or `--flag=value`. `-h` and
// `--help` win over every other problem, so help is never out of reach.
export function parseArgs(argv: readonly string[]): Args {
  const command = commandIn(argv);
  const strings = new Map<string, string>();
  const multis = new Map<string, string[]>();
  const booleans = new Map<string, boolean>();
  const positionals: string[] = [];
  const problems: string[] = [];
  let seenCommand = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const short = SHORT.get(arg);
    if (short !== undefined) {
      booleans.set(short, true);
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      if (!seenCommand && arg === command) seenCommand = true;
      else positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = (eq === -1 ? arg : arg.slice(0, eq)).replace(/^--?/, "");
    const spec = arg.startsWith("--") ? FLAGS.get(name) : undefined;
    if (spec === undefined) {
      const shown = eq === -1 ? arg : arg.slice(0, eq);
      problems.push(`unknown option ${shown}${didYouMean(shown, FLAG_NAMES)}`);
      continue;
    }
    if (spec.type === "boolean") {
      const text = arg.slice(eq + 1);
      const on = eq === -1 ? true : parseBoolean(text);
      if (on !== undefined) booleans.set(name, on);
      else
        problems.push(
          `--${name} takes true or false, not ${JSON.stringify(text)}`,
        );
      continue;
    }
    const value = eq === -1 ? valueAfter(argv, i) : arg.slice(eq + 1);
    if (eq === -1 && value !== undefined) i++;
    if (value === undefined || value === "") {
      problems.push(`--${name} needs a value`);
      continue;
    }
    if (spec.type === "multi") {
      const list = multis.get(name) ?? [];
      list.push(value);
      multis.set(name, list);
    } else strings.set(name, value);
  }

  const help = booleans.get("help") === true;
  const version = booleans.get("version") === true;
  if (help || version) return { ...EMPTY, command, help, version };
  if (problems.length > 0) throw usage(command, problems.join("; "));

  const first = positionals[0];
  if (command === undefined) {
    if (first !== undefined) {
      throw usage(
        undefined,
        `unknown command ${JSON.stringify(first)}${didYouMean(first, COMMANDS)}`,
      );
    }
    throw usage(undefined, `name a command: ${COMMANDS.join(", ")}`);
  }
  for (const name of [
    ...strings.keys(),
    ...multis.keys(),
    ...booleans.keys(),
  ]) {
    const spec = FLAGS.get(name);
    if (spec && !spec.commands.includes(command)) {
      problems.push(
        `--${name} doesn't apply to ${command}; it's for ${spec.commands.join(", ")}`,
      );
      strings.delete(name);
      multis.delete(name);
      booleans.delete(name);
    }
  }

  let format: Format | undefined;
  const formatName = strings.get("format");
  if (formatName !== undefined) {
    if (isOneOf(FORMATS, formatName)) format = formatName;
    else
      problems.push(
        `--format takes ${FORMATS.join(", ")}, not ${JSON.stringify(formatName)}${didYouMean(formatName, FORMATS)}`,
      );
  }
  const json = booleans.get("json");
  if (json === true) {
    if (format !== undefined && format !== "json") {
      problems.push(`--json and --format ${format} disagree: pass one`);
    }
    format = "json";
  }

  let browser: BrowserName | undefined;
  const browserName = strings.get("browser");
  if (browserName !== undefined) {
    if (isOneOf(BROWSERS, browserName)) browser = browserName;
    else
      problems.push(
        `--browser takes ${BROWSERS.join(" or ")}, not ${JSON.stringify(browserName)}${didYouMean(browserName, BROWSERS)}`,
      );
  }

  let baseline = strings.get("baseline");
  if (baseline !== undefined && !BASELINE_NAME.test(baseline)) {
    problems.push(
      `--baseline takes one path segment of letters, digits, ".", "_" or "-", not ${JSON.stringify(baseline)}`,
    );
    baseline = undefined;
  }
  let budget: number | undefined;
  const budgetText = strings.get("budget");
  if (budgetText !== undefined) {
    if (/^\d+$/.test(budgetText)) budget = Number(budgetText);
    else
      problems.push(
        `--budget takes a non-negative integer, not ${JSON.stringify(budgetText)}`,
      );
  }
  let cls: number | undefined;
  const clsText = strings.get("cls");
  if (clsText !== undefined) {
    const value = Number(clsText);
    if (clsText.trim() !== "" && Number.isFinite(value) && value >= 0)
      cls = value;
    else
      problems.push(
        `--cls takes a non-negative number, not ${JSON.stringify(clsText)}`,
      );
  }
  let report: string | undefined;
  const reportText = strings.get("report");
  if (reportText !== undefined) {
    if (reportText.trim() !== "") report = reportText;
    else problems.push("--report takes a file path");
  }
  const updateBaseline = booleans.get("update") === true;
  if (updateBaseline && baseline === undefined)
    problems.push("--update needs --baseline <name>");

  if (booleans.get("color") === true && booleans.get("no-color") === true) {
    problems.push("--color and --no-color disagree: pass one");
  }
  if (problems.length > 0) throw usage(command, problems.join("; "));

  return {
    color:
      booleans.get("color") === true
        ? true
        : booleans.get("no-color") === true
          ? false
          : undefined,
    command,
    help,
    version,
    format,
    config: strings.get("config"),
    positionals,
    browser,
    rules: multis.get("rule") ?? [],
    sweeps: multis.get("sweep") ?? [],
    axe: booleans.get("axe") === true,
    daemon: booleans.get("no-daemon") !== true,
    baseline,
    updateBaseline,
    budget,
    cls,
    clean: booleans.get("clean"),
    report,
    preset: strings.get("preset"),
  };
}

const EMPTY: Args = {
  command: undefined,
  help: false,
  version: false,
  format: undefined,
  config: undefined,
  color: undefined,
  positionals: [],
  browser: undefined,
  rules: [],
  sweeps: [],
  axe: false,
  daemon: true,
  baseline: undefined,
  updateBaseline: false,
  budget: undefined,
  cls: undefined,
  clean: undefined,
  report: undefined,
  preset: undefined,
};

// The format named in `argv` even when the rest doesn't parse, so a
// usage error under `--json` is JSON too.
export function formatIn(argv: readonly string[]): Format | undefined {
  for (const [i, arg] of argv.entries()) {
    if (arg === "--json" || arg === "--json=true" || arg === "--json=1")
      return "json";
    const value =
      arg === "--format"
        ? argv[i + 1]
        : arg.startsWith("--format=")
          ? arg.slice(9)
          : undefined;
    if (value !== undefined && isOneOf(FORMATS, value)) return value;
  }
  return undefined;
}
