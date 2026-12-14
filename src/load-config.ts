import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import type { PlautusConfig, RuleConfig } from "./config.ts";
import { PlautusError } from "./errors.ts";
import { RULE_PRINCIPLES, type RuleName } from "./rules.ts";
import { didYouMean } from "./suggest.ts";

const NAMES = ["plautus.config.ts", "plautus.config.json"];
const KEYS = [
  "url",
  "urls",
  "baseUrl",
  "browser",
  "baseline",
  "budget",
  "presets",
  "rules",
  "sweeps",
];
const RULE_KEYS = [
  "rule",
  "selector",
  "edge",
  "ink",
  "grid",
  "skip",
  "vertical",
  "states",
  "colors",
  "fontSizes",
  "lineHeights",
  "fontWeights",
  "fromRoot",
  "scale",
  "items",
  "min",
  "minPx",
  "maxLineChars",
  "maxPx",
  "max",
  "ms",
  "hidden",
  "tolerance",
  "unstableIds",
  "unstableClasses",
  "tooltips",
  "tooltipTriggers",
  "hoverTimeoutMs",
  "hoverBudgetMs",
];
const BROWSERS = ["chromium", "webkit"] as const;

export interface ResolvedConfig extends PlautusConfig {
  // Where it came from, relative to the working directory; undefined
  // when no file was found, so everything is a default.
  readonly file: string | undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRuleName = (value: string): value is RuleName =>
  Object.hasOwn(RULE_PRINCIPLES, value);

const isBrowserName = (
  value: unknown,
): value is ResolvedConfig["browser"] & string =>
  typeof value === "string" && BROWSERS.some((name) => name === value);

// Like git finding its root: the first directory up from `from` with
// a config, stopping at a package.json so another project's
// never applies.
export function findConfig(from: string): string | undefined {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    for (const name of NAMES) {
      const path = join(dir, name);
      if (existsSync(path)) return path;
    }
    if (existsSync(join(dir, "package.json")) || dirname(dir) === dir) {
      return undefined;
    }
  }
}

function unknownKeys(
  where: string,
  value: Record<string, unknown>,
  known: readonly string[],
  problems: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) {
      problems.push(
        `${where}unknown key "${key}"${didYouMean(key, known, (k) => `"${k}"`)}`,
      );
    }
  }
}

function optionalString(
  value: Record<string, unknown>,
  key: string,
  where: string,
  problems: string[],
): string | undefined {
  const found = value[key];
  if (found === undefined) return undefined;
  if (typeof found === "string" && found !== "") return found;
  problems.push(`${where}${key}: expected a non-empty string`);
  return undefined;
}

function stringList(
  value: Record<string, unknown>,
  key: string,
  where: string,
  problems: string[],
): string[] | undefined {
  const found = value[key];
  if (found === undefined) return undefined;
  if (
    Array.isArray(found) &&
    found.every((item) => typeof item === "string" && item !== "")
  ) {
    return found.filter((item): item is string => typeof item === "string");
  }
  problems.push(`${where}${key}: expected a list of non-empty strings`);
  return undefined;
}

const RULE_VALUE = "expected a string, number, boolean, list, RegExp or null";

function isRuleValue(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof RegExp ||
    (Array.isArray(value) &&
      value.every(
        (item) =>
          typeof item === "string" ||
          typeof item === "number" ||
          typeof item === "boolean",
      ))
  );
}

function parseRule(
  entry: unknown,
  i: number,
  problems: string[],
  prefix = "",
): RuleConfig | undefined {
  const where = `${prefix}rules[${i}].`;
  if (!isRecord(entry)) {
    problems.push(`${prefix}rules[${i}]: expected { rule, ...options }`);
    return undefined;
  }
  unknownKeys(where, entry, RULE_KEYS, problems);
  const ruleName = typeof entry.rule === "string" ? entry.rule : undefined;
  if (ruleName === undefined) {
    problems.push(`${where}rule: expected a rule name`);
  } else if (!isRuleName(ruleName)) {
    problems.push(
      `${where}rule: ${JSON.stringify(ruleName)} isn't a rule${didYouMean(ruleName, Object.keys(RULE_PRINCIPLES))}`,
    );
  }
  const selector = optionalString(entry, "selector", where, problems);
  const options: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (key === "rule" || key === "selector") continue;
    if (!RULE_KEYS.includes(key)) continue;
    if (!isRuleValue(value)) problems.push(`${where}${key}: ${RULE_VALUE}`);
    else options[key] = value;
  }
  if (ruleName === undefined || !isRuleName(ruleName)) return undefined;
  return {
    ...options,
    rule: ruleName,
    ...(selector === undefined ? {} : { selector }),
  };
}

// Checks what the editor can't: a `.json` config, and computed
// values. Every problem at once.
export function parseConfig(
  raw: unknown,
  file: string | undefined,
  preset?: string,
): ResolvedConfig {
  const problems: string[] = [];
  const parsed = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) problems.push("expected an object as the default export");
  unknownKeys("", parsed, KEYS, problems);

  let config: Record<string, unknown> = parsed;
  let where = "";
  if (preset !== undefined) {
    where = `preset "${preset}".`;
    const presets = parsed.presets;
    const chosen =
      isRecord(presets) && Object.hasOwn(presets, preset)
        ? presets[preset]
        : undefined;
    if (!isRecord(chosen)) {
      const available = isRecord(presets) ? Object.keys(presets).sort() : [];
      problems.push(
        `preset "${preset}" not found${available.length > 0 ? ` (available: ${available.join(", ")})` : ""}`,
      );
    } else {
      unknownKeys(
        where,
        chosen,
        KEYS.filter((key) => key !== "presets"),
        problems,
      );
      const { presets: _ignored, ...base } = parsed;
      config = { ...base, ...chosen };
    }
  }

  const url = optionalString(config, "url", where, problems);
  const baseUrl = optionalString(config, "baseUrl", where, problems);
  const urls = stringList(config, "urls", where, problems);
  const sweeps = stringList(config, "sweeps", where, problems);

  let browser: ResolvedConfig["browser"];
  if (config.browser !== undefined) {
    if (isBrowserName(config.browser)) {
      browser = config.browser;
    } else {
      problems.push(
        `${where}browser: expected ${BROWSERS.join(" or ")}, not ${JSON.stringify(config.browser)}`,
      );
    }
  }

  let baseline: ResolvedConfig["baseline"];
  if (config.baseline !== undefined) {
    if (
      typeof config.baseline === "string" &&
      /^[\w-][\w.-]*$/.test(config.baseline)
    ) {
      baseline = config.baseline;
    } else {
      problems.push(
        `${where}baseline: expected one path segment of letters, digits, ".", "_" or "-", not ${JSON.stringify(config.baseline)}`,
      );
    }
  }

  let budget: ResolvedConfig["budget"];
  if (config.budget !== undefined) {
    if (
      typeof config.budget === "number" &&
      Number.isInteger(config.budget) &&
      config.budget >= 0
    ) {
      budget = config.budget;
    } else {
      problems.push(
        `${where}budget: expected a non-negative integer, not ${JSON.stringify(config.budget)}`,
      );
    }
  }

  const rules: RuleConfig[] = [];
  if (config.rules !== undefined) {
    if (Array.isArray(config.rules)) {
      for (const [i, entry] of config.rules.entries()) {
        const parsed = parseRule(entry, i, problems, where);
        if (parsed !== undefined) rules.push(parsed);
      }
    } else
      problems.push(`${where}rules: expected a list of { rule, ...options }`);
  }

  if (problems.length > 0) {
    const name = file ?? "config";
    throw new PlautusError(
      "PL_CONFIG",
      `plautus config: ${name}: ${problems.join(`; ${name}: `)}`,
    );
  }
  return {
    file,
    ...(url === undefined ? {} : { url }),
    ...(urls === undefined ? {} : { urls }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(browser === undefined ? {} : { browser }),
    ...(baseline === undefined ? {} : { baseline }),
    ...(budget === undefined ? {} : { budget }),
    ...(config.rules === undefined ? {} : { rules }),
    ...(sweeps === undefined ? {} : { sweeps }),
  };
}

// The config `--config` names, else the one found from `cwd`, else none.
export async function loadConfig(
  explicit: string | undefined,
  cwd: string,
  preset?: string,
): Promise<ResolvedConfig> {
  const path =
    explicit === undefined ? findConfig(cwd) : resolve(cwd, explicit);
  if (path === undefined) return parseConfig({}, undefined, preset);
  const shown = relative(cwd, path) || path;
  if (!existsSync(path)) {
    throw new PlautusError(
      "PL_CONFIG",
      `plautus config: no file at ${shown}: check the --config path`,
    );
  }
  let raw: unknown;
  try {
    if (path.endsWith(".json")) raw = await Bun.file(path).json();
    else {
      const module: unknown = await import(path);
      raw = isRecord(module) ? module.default : undefined;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new PlautusError(
      "PL_CONFIG",
      `plautus config: ${shown}: could not load: ${message}`,
      { cause: error },
    );
  }
  return parseConfig(raw, shown, preset);
}
