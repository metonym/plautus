import type { CheckFinding } from "./check.ts";
import { plural } from "./terminal.ts";

/** Everything one check run decided, as the experience page shows it. */
export interface ReportData {
  readonly ok: boolean;
  readonly urls: readonly string[];
  readonly rules: number;
  readonly variants: readonly string[];
  readonly browser: string;
  readonly preset: string | undefined;
  readonly urlsFile: string | undefined;
  readonly clean?: boolean;
  readonly findings: readonly CheckFinding[];
  readonly budget:
    | {
        readonly limit: number;
        readonly findings: number;
        readonly over: number;
      }
    | undefined;
  readonly cls:
    | {
        readonly budget: number;
        readonly worst: number;
        readonly over: readonly {
          readonly url: string;
          readonly variant: string;
          readonly score: number;
        }[];
      }
    | undefined;
  readonly baseline:
    | {
        readonly name: string;
        readonly status: string;
        readonly path: string;
        readonly fresh: number;
        readonly gone: number;
      }
    | undefined;
  readonly elapsedMs: number;
}

// Finding text is page content, so it is escaped before it becomes
// report markup: a page must not inject its own into the report.
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const STYLE = `
:root { color-scheme: light dark; }
body { font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 2rem 1rem 3rem; color: #161616; background: #ffffff; }
main { max-width: 72rem; margin: 0 auto; }
h1 { font-size: 1.75rem; line-height: 1.2; margin: 0 0 0.25rem; }
h2 { font-size: 1.125rem; margin: 2rem 0 0.5rem; }
.verdict.good { color: #116329; }
.verdict.bad { color: #b00020; }
.meta { color: #333333; margin: 0 0 1rem; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 0.375rem 0.75rem 0.375rem 0; vertical-align: top; border-bottom: 1px solid #d8d8d8; }
th { font-weight: 600; }
.num { text-align: right; }
code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.875em; }
footer { margin-top: 2.5rem; color: #333333; font-size: 0.875rem; }
@media (prefers-color-scheme: dark) {
  body { background: #161616; color: #f4f4f4; }
  .meta, footer { color: #d0d0d0; }
  th, td { border-bottom-color: #393939; }
  .verdict.good { color: #42be71; }
  .verdict.bad { color: #ff8389; }
}
`;

// Three significant figures, as every plautus number prints, so a
// small shift reads 0.000466 instead of rounding to 0.000.
export function significant(value: number): string {
  return value === 0 ? "0" : String(Number(value.toPrecision(3)));
}

// The rule name `check --clean` files its problems under, beside the
// design rules, so a baseline, a budget and every format take them.
export const CLEAN_RULE = "clean";

// A rule finding and a problem the page reported are counted apart,
// so a reader knows whether to fix the layout or the page's code.
export function findingCounts(
  findings: readonly Pick<CheckFinding, "rule">[],
): string[] {
  const problems = findings.filter(
    (finding) => finding.rule === CLEAN_RULE,
  ).length;
  const ruled = findings.length - problems;
  return [
    ...(ruled === 0 ? [] : [plural(ruled, "finding")]),
    ...(problems === 0 ? [] : [`${plural(problems, "problem")} while loading`]),
  ];
}

/** What a check run concluded: one word, then the facts behind it. */
export interface CheckVerdict {
  readonly ok: boolean;
  readonly word: string;
  readonly reasons: readonly string[];
}

// The terminal, the agent text and the experience page all lead
// with this, so the three can't disagree about a run.
// Whether the findings alone pass: a baseline that holds them, or a
// budget they fit, lets them through; without either, none may stand.
export function findingsPass(
  data: Pick<ReportData, "findings" | "budget" | "baseline">,
): boolean {
  const { baseline, budget } = data;
  if (baseline?.status === "missing" || baseline?.status === "mismatch")
    return false;
  if (budget !== undefined) return budget.over === 0;
  return baseline !== undefined || data.findings.length === 0;
}

export function checkVerdict(
  data: Pick<ReportData, "ok" | "findings" | "budget" | "baseline" | "cls">,
): CheckVerdict {
  const { ok, budget, baseline } = data;
  const findings = data.findings.length;
  const shifted =
    data.cls !== undefined && data.cls.over.length > 0
      ? [
          `layout shift ${significant(data.cls.worst)} past ${data.cls.budget} on ${plural(data.cls.over.length, "page")}`,
        ]
      : [];
  if (baseline?.status === "missing")
    return {
      ok: false,
      word: "No baseline",
      reasons: [
        `${baseline.name} isn't committed, and CI doesn't write one`,
        ...shifted,
      ],
    };
  if (ok) {
    if (findings === 0) return { ok, word: "Clean", reasons: [] };
    if (baseline?.status === "written" || baseline?.status === "updated")
      return {
        ok,
        word: "Recorded",
        reasons: [
          `${plural(findings, "finding")} in baseline ${baseline.name}`,
        ],
      };
    if (baseline !== undefined)
      return {
        ok,
        word: "Held",
        reasons: [`${plural(findings, "known finding")}`],
      };
    // Without a baseline, only a budget lets findings pass.
    return {
      ok,
      word: "Within budget",
      reasons: [`${findings} of ${budget?.limit ?? findings} findings`],
    };
  }
  const reasons: string[] = [];
  // Only failing findings are a reason: ones a baseline holds or a
  // budget allows would send the reader to fix what already passes.
  if (!findingsPass(data)) {
    if (baseline?.status === "mismatch") {
      if (baseline.fresh > 0)
        reasons.push(`${plural(baseline.fresh, "new finding")}`);
      if (baseline.gone > 0)
        reasons.push(`${baseline.gone} gone from baseline ${baseline.name}`);
    } else reasons.push(...findingCounts(data.findings));
    if (budget !== undefined && budget.over > 0)
      reasons.push(`over the budget of ${budget.limit} by ${budget.over}`);
  }
  reasons.push(...shifted);
  return { ok, word: "Failed", reasons };
}

// One verdict for the run, so the page reads top-down: how it
// decided, what it holds limits on, then every finding behind it.
export function renderExperiencePage(data: ReportData): string {
  const judged = checkVerdict(data);
  const verdict =
    judged.reasons.length === 0
      ? judged.word
      : `${judged.word}: ${judged.reasons.join(", ")}`;
  const verdictClass = judged.ok ? "good" : "bad";
  const elapsed =
    data.elapsedMs >= 1000
      ? `${significant(data.elapsedMs / 1000)} s`
      : `${significant(data.elapsedMs)} ms`;
  const meta = `${data.urls.length} ${data.urls.length === 1 ? "page" : "pages"} &middot; ${data.rules} rules &middot; variants ${escapeHtml(data.variants.join(", "))} &middot; ${escapeHtml(data.browser)}${data.preset === undefined ? "" : ` &middot; preset ${escapeHtml(data.preset)}`}${data.urlsFile === undefined ? "" : ` &middot; pages from <code>${escapeHtml(data.urlsFile)}</code>`}${data.clean === true ? " &middot; clean run" : ""} &middot; checked in ${elapsed}`;
  const pages = data.urls
    .map((url) => `<li><code>${escapeHtml(url)}</code></li>`)
    .join("");

  const budgetRows: string[] = [];
  if (data.budget !== undefined)
    budgetRows.push(
      `<tr><td>Findings budget</td><td>${data.budget.findings} of ${data.budget.limit} findings${data.budget.over > 0 ? `, over by ${data.budget.over}` : ""}</td></tr>`,
    );
  if (data.cls !== undefined) {
    const over = data.cls.over
      .map(
        (entry) =>
          `<br>${significant(entry.score)} on <code>${escapeHtml(entry.url)}</code> &middot; ${escapeHtml(entry.variant)}`,
      )
      .join("");
    budgetRows.push(
      `<tr><td>Layout shift on mount</td><td>worst ${significant(data.cls.worst)} of ${data.cls.budget}${over}</td></tr>`,
    );
  }
  if (data.baseline !== undefined)
    budgetRows.push(
      `<tr><td>Baseline <code>${escapeHtml(data.baseline.name)}</code></td><td>${escapeHtml(data.baseline.status)}: ${data.baseline.fresh} fresh, ${data.baseline.gone} gone (<code>${escapeHtml(data.baseline.path)}</code>)</td></tr>`,
    );
  const budgets =
    budgetRows.length === 0
      ? ""
      : `<section><h2>Budgets and drift</h2><table><tbody>${budgetRows.join("")}</tbody></table></section>\n`;

  const byRule = new Map<string, number>();
  for (const finding of data.findings)
    byRule.set(finding.rule, (byRule.get(finding.rule) ?? 0) + 1);
  const ruleRows = [...byRule.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(
      ([rule, count]) =>
        `<tr><td><code>${escapeHtml(rule)}</code></td><td class="num">${count}</td></tr>`,
    )
    .join("");
  const counts =
    ruleRows === ""
      ? ""
      : `<section><h2>Findings by rule</h2><table><thead><tr><th>Rule</th><th class="num">Findings</th></tr></thead><tbody>${ruleRows}</tbody></table></section>\n`;

  const findingRows = data.findings
    .map(
      (finding) =>
        `<tr><td><code>${escapeHtml(finding.rule)}</code></td><td>${escapeHtml(finding.kind)}</td><td><code>${escapeHtml(finding.url)}</code> &middot; ${escapeHtml(finding.variant)}</td><td><code>${escapeHtml(finding.path)}</code></td><td>${escapeHtml(finding.message)}</td></tr>`,
    )
    .join("");
  const findings =
    findingRows === ""
      ? `<section><h2>Findings</h2><p>No findings.</p></section>\n`
      : `<section><h2>Findings</h2><table><thead><tr><th>Rule</th><th>Kind</th><th>Page</th><th>Path</th><th>Message</th></tr></thead><tbody>${findingRows}</tbody></table></section>\n`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Plautus check: ${escapeHtml(verdict)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>Plautus check &mdash; <span class="verdict ${verdictClass}">${escapeHtml(verdict)}</span></h1>
<p class="meta">${meta}</p>
<ul class="meta">${pages}</ul>
${budgets}${counts}${findings}<footer>Generated by <code>plautus check</code> from this run alone. Re-run to refresh it.</footer>
</main>
</body>
</html>
`;
}
