import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import type { PlautusConfig } from "./config.ts";
import { PlautusError } from "./errors.ts";
import { type AnyRuleOptions, isDefaultKey, ownKeys } from "./rules-page.ts";
import { type RuleName, RULES } from "./rules.ts";
import { didYouMean } from "./suggest.ts";
import { type CaseOf, casesOf } from "./sweep.ts";

const NAMES = ["plautus.config.ts", "plautus.config.json"];
const KEYS = [
  "url",
  "urls",
  "urlsFile",
  "baseUrl",
  "browser",
  "baseline",
  "budget",
  "cls",
  "clean",
  "report",
  "presets",
  "rules",
  "sweeps",
  "cases",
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
  "tokensFile",
  "colors",
  "fontSizes",
  "lineHeights",
  "fontWeights",
  "fromRoot",
  "scale",
  "items",
  "ratio",
  "min",
  "minPx",
  "maxLineChars",
  "maxPx",
  "include",
  "maxShift",
  "within",
  "close",
  "scrollLock",
  "timeoutMs",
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
const CLEAN_KEYS = ["ignore"];

// A rule entry once parsed: its keys were checked against its rule,
// so the shape is one bag the compiler no longer pairs with the name.
export type RuleEntry = AnyRuleOptions & {
  readonly rule: RuleName;
  readonly selector?: string;
  readonly tokensFile?: string;
};

export interface ResolvedConfig extends Omit<PlautusConfig, "rules" | "cases"> {
  readonly rules?: readonly RuleEntry[];
  // Every case, read and named as `sweep` reads them.
  readonly cases?: readonly CaseOf[];
  // Where it came from, relative to the working directory; undefined
  // when no file was found, so everything is a default.
  readonly file: string | undefined;
}

/** The token sets a token file gives, by kind. */
export interface TokenFileValues {
  readonly colors: readonly string[];
  readonly fontSizes: readonly (number | string)[];
  readonly lineHeights: readonly (number | string)[];
  readonly fontWeights: readonly number[];
}

const TOKEN_KINDS = [
  "colors",
  "fontSizes",
  "lineHeights",
  "fontWeights",
] as const;
const LENGTH_TOKEN = /^-?\d*\.?\d+(px|rem|em|pt|%|vh|vw|ch|ex|svh|lvh|dvh)$/;
const NUMBER_TOKEN = /^-?\d*\.?\d+$/;

/** The token sets being built, mutable while a file is read. */
interface TokenAccumulator {
  readonly colors: string[];
  readonly fontSizes: (number | string)[];
  readonly lineHeights: (number | string)[];
  readonly fontWeights: number[];
}

// A token file already split by kind keeps its kinds, so a number in
// `fontSizes` stays a size instead of becoming a weight by guessing.
function addSplitSets(
  parsed: Record<string, unknown>,
  file: string,
  sets: TokenAccumulator,
): void {
  for (const kind of TOKEN_KINDS) {
    const list = parsed[kind];
    if (list === undefined) continue;
    if (!Array.isArray(list))
      throw new Error(`${file}: ${kind}: expected a list`);
    for (const item of list) {
      if (kind === "colors") {
        if (typeof item !== "string")
          throw new Error(`${file}: colors: expected strings`);
        sets.colors.push(item);
      } else if (kind === "fontWeights") {
        const weight =
          typeof item === "number"
            ? item
            : typeof item === "string" && NUMBER_TOKEN.test(item.trim())
              ? Number(item.trim())
              : Number.NaN;
        if (!Number.isFinite(weight))
          throw new Error(`${file}: fontWeights: expected numbers`);
        sets.fontWeights.push(weight);
      } else if (typeof item === "string" || typeof item === "number") {
        (kind === "fontSizes" ? sets.fontSizes : sets.lineHeights).push(item);
      } else {
        throw new Error(`${file}: ${kind}: expected strings or numbers`);
      }
    }
  }
}

/** The one kind a typed or well-named token is, or `skip` for none. */
type TokenKind = "color" | "fontSize" | "lineHeight" | "fontWeight" | "skip";

// W3C design-token types that settle a kind alone; `dimension` and
// `number` don't, so the token's name decides those.
const TYPE_KINDS: Readonly<Record<string, TokenKind>> = {
  color: "color",
  fontWeight: "fontWeight",
  fontFamily: "skip",
  duration: "skip",
  cubicBezier: "skip",
  shadow: "skip",
  border: "skip",
  strokeStyle: "skip",
  transition: "skip",
  gradient: "skip",
};

// Checked in order, so `line-height` is a line height before
// `height` reads as a layout length.
const NAME_KINDS: readonly (readonly [RegExp, TokenKind])[] = [
  [/line-?height|leading/, "lineHeight"],
  [/weight/, "fontWeight"],
  [/font-?size|text-?size/, "fontSize"],
  [/colou?r/, "color"],
  [
    /spac|gap|radius|duration|delay|easing|z-?index|shadow|family|breakpoint|opacity|width|height|inset/,
    "skip",
  ],
];

const WEIGHT_NAMES: Readonly<Record<string, number>> = {
  thin: 100,
  hairline: 100,
  "extra-light": 200,
  extralight: 200,
  light: 300,
  normal: 400,
  regular: 400,
  medium: 500,
  "semi-bold": 600,
  semibold: 600,
  bold: 700,
  "extra-bold": 800,
  extrabold: 800,
  black: 900,
  heavy: 900,
};

function tokenKind(
  type: string | undefined,
  name: string,
): TokenKind | undefined {
  const typed = type === undefined ? undefined : TYPE_KINDS[type];
  if (typed !== undefined) return typed;
  const lower = name.toLowerCase();
  for (const [pattern, kind] of NAME_KINDS)
    if (pattern.test(lower)) return kind;
  return undefined;
}

// A W3C dimension may be `{ value, unit }` instead of a string.
function tokenValue(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const amount = value["value"];
  const unit = value["unit"];
  return typeof amount === "number" && typeof unit === "string"
    ? `${amount}${unit}`
    : value;
}

// A token's kind comes from its `$type`, else its name (a custom
// property's, or a JSON token's key path), so a spacing token isn't
// read as a font size. A token with neither is classified as
// `fromRoot` classifies the root's properties: a number is a weight
// and a line height ratio, a length is a size and a line height, and
// anything else is a color the page drops when it is not one.
export function parseTokenFile(text: string, file: string): TokenFileValues {
  const colors: string[] = [];
  const fontSizes: (number | string)[] = [];
  const lineHeights: (number | string)[] = [];
  const fontWeights: number[] = [];
  const addNumber = (value: number): void => {
    lineHeights.push(value);
    if (Number.isInteger(value) && value >= 1 && value <= 1000)
      fontWeights.push(value);
  };
  const addKnown = (raw: unknown, kind: TokenKind): void => {
    if (kind === "skip") return;
    const value = typeof raw === "string" ? raw.trim() : raw;
    if (value === "") return;
    if (kind === "color") {
      if (typeof value === "string") colors.push(value);
      return;
    }
    const number =
      typeof value === "number"
        ? value
        : typeof value === "string" && NUMBER_TOKEN.test(value)
          ? Number(value)
          : undefined;
    if (kind === "fontWeight") {
      const weight =
        number ??
        (typeof value === "string"
          ? WEIGHT_NAMES[value.toLowerCase()]
          : undefined);
      if (weight !== undefined && Number.isFinite(weight))
        fontWeights.push(weight);
      return;
    }
    const target = kind === "fontSize" ? fontSizes : lineHeights;
    if (number !== undefined && Number.isFinite(number)) target.push(number);
    else if (typeof value === "string" && LENGTH_TOKEN.test(value))
      target.push(value);
  };
  const add = (value: unknown, kind?: TokenKind): void => {
    if (kind !== undefined) {
      addKnown(value, kind);
      return;
    }
    if (typeof value === "number") {
      if (Number.isFinite(value)) addNumber(value);
      return;
    }
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed === "") return;
    if (NUMBER_TOKEN.test(trimmed)) {
      addNumber(Number(trimmed));
      return;
    }
    if (LENGTH_TOKEN.test(trimmed)) {
      fontSizes.push(trimmed);
      lineHeights.push(trimmed);
      return;
    }
    colors.push(trimmed);
  };
  const leaf = (
    value: unknown,
    path: readonly string[],
    type: string | undefined,
  ): void => {
    // A typography token holds a size, line height and weight at once.
    if (type === "typography" && isRecord(value)) {
      for (const [key, part] of Object.entries(value))
        add(tokenValue(part), tokenKind(undefined, key) ?? "skip");
      return;
    }
    add(tokenValue(value), tokenKind(type, path.join("-")));
  };
  // The W3C format lets a group set `$type` for its tokens, so the type
  // is carried down instead of read only on the leaf.
  const visit = (
    node: unknown,
    path: readonly string[],
    type: string | undefined,
  ): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, path, type);
      return;
    }
    if (isRecord(node)) {
      const own = typeof node["$type"] === "string" ? node["$type"] : type;
      for (const key of ["$value", "value"]) {
        if (Object.hasOwn(node, key)) {
          leaf(node[key], path, own);
          return;
        }
      }
      for (const [key, child] of Object.entries(node))
        if (!key.startsWith("$")) visit(child, [...path, key], own);
      return;
    }
    leaf(node, path, type);
  };
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${file}: invalid JSON: ${message}`, { cause: error });
    }
    if (
      isRecord(parsed) &&
      TOKEN_KINDS.some((kind) => Object.hasOwn(parsed, kind))
    ) {
      addSplitSets(parsed, file, {
        colors,
        fontSizes,
        lineHeights,
        fontWeights,
      });
    } else {
      visit(parsed, [], undefined);
    }
  } else {
    for (const match of text.matchAll(/--([\w-]+)\s*:\s*([^;{}]+);?/g))
      add(match[2], tokenKind(undefined, match[1] ?? ""));
  }
  const dedup = <T>(values: readonly T[]): readonly T[] => [...new Set(values)];
  return {
    colors: dedup(colors),
    fontSizes: dedup(fontSizes),
    lineHeights: dedup(lineHeights),
    fontWeights: dedup(fontWeights),
  };
}

// Listed values join the file's, so a config can read its tokens and
// still allow the few the file does not name.
function union<T>(
  listed: readonly T[] | undefined,
  fromFile: readonly T[],
): readonly T[] | undefined {
  if (listed === undefined && fromFile.length === 0) return undefined;
  return [...new Set([...(listed ?? []), ...fromFile])];
}

// One page per line, so a generated route list (a sitemap, a docs
// manifest) feeds check without being copied into the config by hand.
export function parseUrlsFile(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRuleName = (value: string): value is RuleName =>
  Object.hasOwn(RULES, value);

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
        `${where === "" ? "" : `${where.slice(0, -1)}: `}unknown key "${key}"${didYouMean(key, known, (k) => `"${k}"`)}`,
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
): RuleEntry | undefined {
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
      `${where}rule: ${JSON.stringify(ruleName)} isn't a rule${didYouMean(ruleName, Object.keys(RULES))}`,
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
  const tokensFile = options["tokensFile"];
  if (tokensFile !== undefined && typeof tokensFile !== "string")
    problems.push(`${where}tokensFile: expected a path to a token file`);
  const max = options["max"];
  if (
    max !== undefined &&
    !(typeof max === "number" && Number.isInteger(max) && max > 0)
  )
    problems.push(`${where}max: expected a whole number above 0`);
  const ratio = options["ratio"];
  if (ratio !== undefined && !(typeof ratio === "number" && ratio > 0))
    problems.push(`${where}ratio: expected a number above 0`);
  const maxShift = options["maxShift"];
  if (
    maxShift !== undefined &&
    !(
      typeof maxShift === "number" &&
      Number.isFinite(maxShift) &&
      maxShift >= 0
    )
  )
    problems.push(`${where}maxShift: expected a layout shift score, 0 or more`);
  // A layout shift scores the viewport, not an element.
  if (ruleName === "shift" && selector !== undefined)
    problems.push(
      `${where}selector: shift scores the whole page's layout shift, so it takes no selector`,
    );
  const within = options["within"];
  if (
    within !== undefined &&
    !(typeof within === "number" && Number.isFinite(within) && within >= 0)
  )
    problems.push(`${where}within: expected a time in ms, 0 or more`);
  // A request belongs to the page; `include` picks which ones.
  if (ruleName === "feedback") {
    if (selector !== undefined)
      problems.push(
        `${where}selector: feedback holds the page's requests, so it takes no selector; pick them with include`,
      );
    const include = options["include"];
    if (
      include !== undefined &&
      ![include].flat().every((glob) => typeof glob === "string" && glob !== "")
    )
      problems.push(
        `${where}include: expected a URL glob or a list of them, as /api/*`,
      );
  }
  // The dialog is what one trigger opens, so the selector names it.
  if (ruleName === "dialog" && selector === undefined)
    problems.push(
      `${where}selector: dialog opens from its trigger, so it needs a selector naming that trigger`,
    );
  const close = options["close"];
  if (close !== undefined && !(typeof close === "string" && close.trim()))
    problems.push(
      `${where}close: expected "Escape" or a selector for the control that closes the dialog`,
    );
  const scrollLock = options["scrollLock"];
  if (scrollLock !== undefined && typeof scrollLock !== "boolean")
    problems.push(`${where}scrollLock: expected true or false`);
  const timeoutMs = options["timeoutMs"];
  if (
    timeoutMs !== undefined &&
    !(
      typeof timeoutMs === "number" &&
      Number.isFinite(timeoutMs) &&
      timeoutMs > 0
    )
  )
    problems.push(`${where}timeoutMs: expected a time in ms, above 0`);
  // A key the rule doesn't read would do nothing, so it fails here.
  const own = ownKeys(ruleName);
  for (const key of Object.keys(options)) {
    if (key === "tokensFile" ? ruleName === "tokens" : own.includes(key))
      continue;
    if (isDefaultKey(key)) continue;
    const reads = ruleName === "tokens" ? [...own, "tokensFile"] : own;
    problems.push(
      `${where}${key}: ${ruleName} doesn't read it; it reads ${reads.length > 0 ? reads.join(", ") : "only the defaults"}`,
    );
  }
  return {
    ...options,
    rule: ruleName,
    ...(selector === undefined ? {} : { selector }),
  };
}

// Checks what the editor can't: a `.json` config, and computed
// values. Every problem at once.
const PAGE_KEYS = ["url", "urls", "urlsFile"] as const;

export function parseConfig(
  raw: unknown,
  file: string | undefined,
  preset?: string,
): ResolvedConfig {
  const problems: string[] = [];
  const parsed = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) problems.push("expected an object as the default export");
  unknownKeys("", parsed, KEYS, problems);
  const { presets, ...base } = parsed;
  const fromBase = resolveFields(base, "", problems);

  // Every preset is checked on every run, so a typo in one fails now,
  // not on the day someone first picks it.
  const named = new Map<string, Record<string, unknown>>();
  if (presets !== undefined && !isRecord(presets))
    problems.push("presets: expected an object of named presets");
  if (isRecord(presets)) {
    for (const [name, value] of Object.entries(presets)) {
      const where = `presets.${name}.`;
      if (!isRecord(value)) {
        problems.push(`presets.${name}: expected an object of config fields`);
        continue;
      }
      unknownKeys(
        where,
        value,
        KEYS.filter((key) => key !== "presets"),
        problems,
      );
      resolveFields(value, where, problems);
      named.set(name, value);
    }
  }
  const chosen = preset === undefined ? undefined : named.get(preset);
  if (
    preset !== undefined &&
    chosen === undefined &&
    !(isRecord(presets) && Object.hasOwn(presets, preset))
  ) {
    const available = [...named.keys()].sort();
    problems.push(
      file === undefined
        ? `preset "${preset}" not found: no plautus.config.ts was found to hold it`
        : `preset "${preset}" not found${available.length > 0 ? ` (available: ${available.join(", ")})` : ""}`,
    );
  }

  if (problems.length > 0) {
    const name = file ?? "config";
    throw new PlautusError(
      "PL_CONFIG",
      `plautus config: ${name}: ${problems.join(`; ${name}: `)}`,
    );
  }
  if (chosen === undefined) return { file, ...fromBase };
  // The pages are one choice made three ways: a preset naming its own
  // pages replaces the base's instead of joining them.
  const merged: Record<string, unknown> = { ...base };
  if (PAGE_KEYS.some((key) => Object.hasOwn(chosen, key)))
    for (const key of PAGE_KEYS) delete merged[key];
  // Both halves were checked above, so the merge can't add a problem.
  return { file, ...resolveFields({ ...merged, ...chosen }, "", []) };
}

function resolveFields(
  config: Record<string, unknown>,
  where: string,
  problems: string[],
): Omit<ResolvedConfig, "file"> {
  const url = optionalString(config, "url", where, problems);
  const baseUrl = optionalString(config, "baseUrl", where, problems);
  const urls = stringList(config, "urls", where, problems);
  const urlsFile = optionalString(config, "urlsFile", where, problems);
  const sweeps = stringList(config, "sweeps", where, problems);

  let cases: readonly CaseOf[] | undefined;
  if (config.cases !== undefined) {
    try {
      cases = casesOf(config.cases);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      problems.push(`${where}cases ${reason}`);
    }
  }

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

  let cls: ResolvedConfig["cls"];
  if (config.cls !== undefined) {
    if (
      typeof config.cls === "number" &&
      Number.isFinite(config.cls) &&
      config.cls >= 0
    ) {
      cls = config.cls;
    } else {
      problems.push(
        `${where}cls: expected a non-negative number, not ${JSON.stringify(config.cls)}`,
      );
    }
  }

  const clean = parseClean(config.clean, where, problems);
  const report = optionalString(config, "report", where, problems);

  const rules: RuleEntry[] = [];
  if (config.rules !== undefined) {
    if (Array.isArray(config.rules)) {
      for (const [i, entry] of config.rules.entries()) {
        const parsed = parseRule(entry, i, problems, where);
        if (parsed !== undefined) rules.push(parsed);
      }
    } else
      problems.push(`${where}rules: expected a list of { rule, ...options }`);
  }

  return {
    ...(url === undefined ? {} : { url }),
    ...(urls === undefined ? {} : { urls }),
    ...(urlsFile === undefined ? {} : { urlsFile }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(browser === undefined ? {} : { browser }),
    ...(baseline === undefined ? {} : { baseline }),
    ...(budget === undefined ? {} : { budget }),
    ...(cls === undefined ? {} : { cls }),
    ...(clean === undefined ? {} : { clean }),
    ...(report === undefined ? {} : { report }),
    ...(config.rules === undefined ? {} : { rules }),
    ...(sweeps === undefined ? {} : { sweeps }),
    ...(cases === undefined ? {} : { cases }),
  };
}

// `true`, `false` or `{ ignore }`, the ignore list as `watch` takes
// it, so a config and a test leave the same problems out.
function parseClean(
  value: unknown,
  where: string,
  problems: string[],
): ResolvedConfig["clean"] {
  if (value === undefined || typeof value === "boolean") return value;
  if (!isRecord(value)) {
    problems.push(
      `${where}clean: expected true, false or { ignore: [...] }, not ${JSON.stringify(value)}`,
    );
    return undefined;
  }
  unknownKeys(`${where}clean.`, value, CLEAN_KEYS, problems);
  const ignore = value["ignore"];
  if (ignore === undefined) return {};
  const patterns = Array.isArray(ignore)
    ? ignore.filter(
        (item): item is string | RegExp =>
          item instanceof RegExp || (typeof item === "string" && item !== ""),
      )
    : [];
  if (!Array.isArray(ignore) || patterns.length !== ignore.length) {
    problems.push(
      `${where}clean.ignore: expected a list of non-empty strings found in a problem's text or URL, or RegExps`,
    );
    return undefined;
  }
  return { ignore: patterns };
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
  const parsed = parseConfig(raw, shown, preset);
  // The config is found by walking up, so a report path resolved from
  // the working directory would land wherever check happened to run.
  const config =
    parsed.report === undefined
      ? parsed
      : {
          ...parsed,
          report:
            relative(cwd, resolve(dirname(path), parsed.report)) ||
            parsed.report,
        };
  const listed = config.rules;
  const readsTokens =
    listed !== undefined &&
    listed.some((rule) => rule.tokensFile !== undefined);
  if (config.urlsFile === undefined && !readsTokens) return config;
  const dir = dirname(path);
  let urls = config.urls;
  if (config.urlsFile !== undefined) {
    const urlsPath = resolve(dir, config.urlsFile);
    let text: string;
    try {
      text = await Bun.file(urlsPath).text();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new PlautusError(
        "PL_CONFIG",
        `plautus config: ${shown}: urlsFile ${JSON.stringify(config.urlsFile)}: ${message}`,
        { cause: error },
      );
    }
    const fromFile = parseUrlsFile(text);
    urls =
      fromFile.length === 0 && config.urls === undefined
        ? undefined
        : [...new Set([...fromFile, ...(config.urls ?? [])])];
  }
  const rules: RuleEntry[] = [];
  for (const rule of listed ?? []) {
    if (rule.tokensFile === undefined) {
      rules.push(rule);
      continue;
    }
    const tokenPath = resolve(dir, rule.tokensFile);
    const tokenName = relative(cwd, tokenPath) || tokenPath;
    let values: TokenFileValues;
    try {
      values = parseTokenFile(await Bun.file(tokenPath).text(), tokenName);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new PlautusError(
        "PL_CONFIG",
        `plautus config: ${shown}: tokensFile ${JSON.stringify(rule.tokensFile)}: ${message}`,
        { cause: error },
      );
    }
    const colors = union(rule.colors, values.colors);
    const fontSizes = union(rule.fontSizes, values.fontSizes);
    const lineHeights = union(rule.lineHeights, values.lineHeights);
    const fontWeights = union(rule.fontWeights, values.fontWeights);
    rules.push({
      ...rule,
      ...(colors === undefined ? {} : { colors }),
      ...(fontSizes === undefined ? {} : { fontSizes }),
      ...(lineHeights === undefined ? {} : { lineHeights }),
      ...(fontWeights === undefined ? {} : { fontWeights }),
    });
  }
  return {
    ...config,
    ...(urls === undefined ? {} : { urls }),
    ...(listed === undefined ? {} : { rules }),
  };
}
