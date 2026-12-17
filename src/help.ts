import { version } from "../package.json";
import type { Command } from "./args.ts";
import { type Paint, SEPARATOR } from "./terminal.ts";

// One status line, Usage, Commands, Options, Examples, then the
// agent section (cli.md, Help text), within 80 columns. A flag's
// default goes in gray after the separator, so the eye finds the
// flag first.
const flag = (p: Paint, name: string, does: string, preset?: string) =>
  `  ${name.padEnd(21)}${does}${preset === undefined ? "" : p.dim(`${SEPARATOR}${preset}`)}`;

const COMMON = (p: Paint) =>
  `  ${p.dim("and --config, --format, --json, --color, as for every command")}`;

const CHECK_FLAGS = (p: Paint) =>
  [
    flag(p, "--browser <name>", "chromium or webkit", "default chromium"),
    flag(p, "--rule <name>", "also run a page-wide rule", "repeatable"),
    flag(p, "--sweep <token>", "also check at 320, rtl, dark…", "repeatable"),
    flag(p, "--axe", "also run an axe-core sweep", "needs axe-core"),
    flag(p, "--no-daemon", "launch Chromium directly", "default daemon lease"),
    flag(
      p,
      "--baseline <name>",
      "hold findings to a named baseline",
      "needs a commit",
    ),
    flag(
      p,
      "--update",
      "accept findings into the baseline",
      "needs --baseline",
    ),
    flag(p, "--budget <n>", "fail only past n findings", "default 0"),
    flag(p, "--cls <max>", "fail past this layout shift on mount", "off"),
    flag(p, "--clean", "fail on errors and failed loads", "off"),
    flag(p, "--report <file>", "write an HTML experience page", "off"),
    flag(p, "--preset <name>", "apply a named preset from the config"),
  ].join("\n");

const example = (p: Paint, intent: string, command: string) =>
  `  ${p.dim(`# ${intent}`)}\n  ${command}`;

function top(p: Paint): string {
  return `${p.bold("plautus")} ${version}${p.dim(`${SEPARATOR}UI quality checks: design rules on a page, in a real browser`)}

${p.bold("Usage")}
  plautus <command> [url...] [options]

${p.bold("Commands")}
  check [url...]       run design rules on pages in a real browser
  why <rule>           one rule's principle, source and cost

${p.bold("Options")}
${CHECK_FLAGS(p)}
${flag(p, "--config <path>", "the config file", "plautus.config.ts, found walking up")}
${flag(p, "--format <name>", "human, agent or json", "agent for a coding agent")}
${flag(p, "--json", "same as --format json")}
${flag(p, "--color, --no-color", "force color on or off", "on in a terminal")}
${flag(p, "-h, --help", "help; <command> --help for a command's")}
${flag(p, "-v, --version", "the version")}

${p.bold("Examples")}
${example(p, "the page-wide rules on a deployed page", "plautus check https://example.com")}
${example(p, "a local page, machine-read for an agent", "plautus check http://localhost:5173 --json")}
${example(p, "why rows keep one pitch", "plautus why pitch")}

${p.bold("For agents")}
  Run check --clean --json; read ok and summary. Exit 0 pass, 1 fail,
  2 called wrong. A finding carries rule, kind, path, message, its
  principle, url and variant; fix by kind and path, then rerun.`;
}

const COMMAND_HELP: Record<Command, (p: Paint) => string> = {
  check: (
    p,
  ) => `${p.bold("plautus check")}${p.dim(`${SEPARATOR}design rules on pages, in a real browser`)}

${p.bold("Usage")}
  plautus check [url...] [options]

  Each page is loaded and settled, then the page-wide rules run:
  overflow, borders, text fit, rings, occlusion, target size,
  readable text, stray scroll, sharp images and reduced motion,
  plus any rule the config or --rule names. URLs default to the
  config's, resolved against its baseUrl. Exits 1 when the verdict
  fails: findings, baseline drift, a missing baseline, or a findings
  or layout-shift budget run over. With --clean, a console error, an
  uncaught error, or a request that failed or answered 400 or above
  as a page loads is a finding too. Needs statius, loaded to drive
  the browser.

${p.bold("Options")}
${CHECK_FLAGS(p)}

${COMMON(p)}

${p.bold("Examples")}
${example(p, "a deployed page", "plautus check https://example.com")}
${example(p, "tokens from the config, plus axe", "plautus check --axe")}
${example(p, "the config's ci preset, with a page to share", "plautus check --preset ci --report out/check.html")}
${example(p, "fail when the page shifts on mount", "plautus check http://localhost:5173 --cls 0.1")}
${example(p, "also fail on console errors and broken requests", "plautus check http://localhost:5173 --clean")}`,

  why: (
    p,
  ) => `${p.bold("plautus why")}${p.dim(`${SEPARATOR}one rule's principle, source and cost`)}

${p.bold("Usage")}
  plautus why <rule> [options]

  Names a rule (aligned) and prints the principle its failures end
  with, and the matcher call that holds a scope to it.

${p.bold("Examples")}
${example(p, "the pitch rule", "plautus why pitch")}
${example(p, "as JSON", "plautus why fits --json")}`,
};

export function helpText(command: Command | undefined, paint: Paint): string {
  return command === undefined ? top(paint) : COMMAND_HELP[command](paint);
}
