import type { RuleName, RuleOptions } from "./rules.ts";
import type { SweepCases } from "./sweep.ts";

// What `plautus check` reads from `plautus.config.ts`: the pages to
// check, the browser, and the rules beyond the page-wide defaults.
// A flag overrides the matching field; a bad key fails before work.

/**
 * One rule a config entry runs, its own options beside its name:
 * `{ rule: "target", min: 44 }`. A key the rule doesn't read fails
 * when the config loads.
 */
export type RuleConfig = {
  readonly [R in RuleName]: RuleOptions<R> & {
    /** The rule's short name, as `why` takes: `aligned`, `tokens`. */
    readonly rule: R;
    /** What to check, one group per match. Default the page. */
    readonly selector?: string;
  } & (R extends "tokens"
      ? {
          /**
           * A token file to read the allowed values from, as CSS
           * custom properties or JSON; listed sets join what it gives.
           */
          readonly tokensFile?: string;
        }
      : unknown);
}[RuleName];

/** What `check --clean` leaves out, as `watch` takes it. */
export interface CleanConfig {
  /**
   * Problems the run may report: a string is found in a problem's
   * text or URL, a RegExp tested against each.
   */
  readonly ignore?: readonly (string | RegExp)[];
}

/** One named set of config fields a preset applies over the base. */
export interface PresetConfig {
  /** One page, when `urls` is more than one needs. */
  readonly url?: string;
  /** The pages to check, each resolved against `baseUrl`. */
  readonly urls?: readonly string[];
  /** A file of pages to check, one per line, beside the config. */
  readonly urlsFile?: string;
  /** Where relative URLs resolve, as `http://localhost:5173`. */
  readonly baseUrl?: string;
  /** The browser to launch. Default `chromium`. */
  readonly browser?: "chromium" | "webkit";
  /** Baseline name `check` holds findings to. Default none. */
  readonly baseline?: string;
  /** Findings `check` tolerates before it fails. Default 0. */
  readonly budget?: number;
  /**
   * Layout shift on mount `check` tolerates before it fails, scored
   * as the `shift` rule scores it.
   */
  readonly cls?: number;
  /**
   * Also fail on what the page reports going wrong as it loads and
   * settles: a console error, an uncaught exception or rejection, the
   * page or a subresource answered 400 or above, a request that got
   * no answer.
   * `{ ignore }` leaves some out. `--clean` turns it on. Default off.
   */
  readonly clean?: boolean | CleanConfig;
  /** An HTML experience page `check` writes for the run. */
  readonly report?: string;
  /** The rules to run, replacing the page-wide defaults. */
  readonly rules?: readonly RuleConfig[];
  /** Sweep tokens to also check each page under. */
  readonly sweeps?: readonly string[];
  /** Query params to check each page under, every combination. */
  readonly cases?: SweepCases;
}

/** The config file's shape, as a user writes it. */
export interface PlautusConfig {
  /** One page, when `urls` is more than one needs. */
  readonly url?: string;
  /** The pages to check, each resolved against `baseUrl`. */
  readonly urls?: readonly string[];
  /** A file of pages to check, one per line, beside the config. */
  readonly urlsFile?: string;
  /** Where relative URLs resolve, as `http://localhost:5173`. */
  readonly baseUrl?: string;
  /** The browser to launch. Default `chromium`. */
  readonly browser?: "chromium" | "webkit";
  /** Baseline name `check` holds findings to. Default none. */
  readonly baseline?: string;
  /** Findings `check` tolerates before it fails. Default 0. */
  readonly budget?: number;
  /**
   * Layout shift on mount `check` tolerates before it fails, scored
   * as the `shift` rule scores it.
   */
  readonly cls?: number;
  /**
   * Also fail on what the page reports going wrong as it loads and
   * settles: a console error, an uncaught exception or rejection, the
   * page or a subresource answered 400 or above, a request that got
   * no answer.
   * `{ ignore }` leaves some out. `--clean` turns it on. Default off.
   */
  readonly clean?: boolean | CleanConfig;
  /** An HTML experience page `check` writes for the run. */
  readonly report?: string;
  /**
   * The rules to run, replacing the page-wide defaults. A rule a
   * `--rule` flag names joins them on the page when it isn't there.
   */
  readonly rules?: readonly RuleConfig[];
  /**
   * Sweep tokens to also check each page under, one variant per
   * token: a width in px, `pseudo`, `zoom`, `spacing`, `forced`,
   * `dark`, `light`, `rtl`, `ltr` or `calm`.
   */
  readonly sweeps?: readonly string[];
  /**
   * Query params to check each page under, every combination of their
   * values, each one a page of its own: `{ kind: ["primary",
   * "secondary"], size: ["sm", "lg"] }` checks `?kind=primary&size=sm`
   * and 3 more, beside the params a URL has. At most 256.
   */
  readonly cases?: SweepCases;
  /** Named field sets `--preset` applies over the fields above. */
  readonly presets?: Readonly<Record<string, PresetConfig>>;
}
