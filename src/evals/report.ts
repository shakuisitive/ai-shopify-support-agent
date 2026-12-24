/**
 * What a full backtest leaves in git: a machine-readable results file, per eval case, and REPORT.md,
 * the only source of the numbers quoted elsewhere. Both are built here from the run and its scores;
 * the script that writes them is a thin wrapper.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { INTENTS, OUTCOMES, REASON_CODES, ROUTES, type AgentResult, type Route } from "../agent/result";
import { formatAgreement } from "./calibration";
import type { EvalCase } from "./eval-case";
import { canonicalJson } from "./model-cache";
import { slug } from "./orders";
import { readTextIfExists } from "./read-text";
import type { ScoredRun } from "./run-summary";
import type { EvalReport } from "./runner";
import { formatRate, gateChecks, type EvalMetrics, type GateMiss } from "./scoring";
import { usd, type HandRerun } from "./spend";

/** The committed results of the latest full backtest, relative to the repo root. */
export const EVAL_RESULTS_FILE = "evals/results.json";

/** The committed report of the latest full backtest, relative to the repo root. */
export const EVAL_REPORT_FILE = "evals/REPORT.md";

const route = z.enum(ROUTES);
const micros = z.number().nonnegative();

const caseResultSchema = z.strictObject({
  id: slug,
  /** The Run's outcome, or why the case could not run. */
  outcome: z.enum([...OUTCOMES, "cache_miss", "failed"]),
  /** Classify's confidence; null when the case did not run or Classify gave none. */
  confidence: z.number().min(0).max(1).nullable(),
  intents: z.array(z.enum(INTENTS)),
  codes: z.array(z.enum(REASON_CODES)),
  route: route.nullable(),
  /** The Route had confidence not mattered, so the threshold can be swept without re-running anything. */
  routeWithoutLowConfidence: route.nullable(),
  /** What the Run cost had nothing been cached. */
  costMicros: micros,
  judgeCostMicros: micros,
  /** The judge's 1–5 overall score; null when the reply was not judged. */
  judgeScore: z.number().int().min(1).max(5).nullable(),
  /** The checks the case missed, in words; empty when it passed. */
  misses: z.array(z.string()),
  /** Changes whenever the case's labels do. */
  labelHash: z.string().regex(/^[0-9a-f]{64}$/),
});

const resultsSchema = z.strictObject({
  ranAt: z.iso.datetime(),
  modelId: z.string().min(1),
  cases: z.array(caseResultSchema),
});

export type CaseResult = z.infer<typeof caseResultSchema>;
export type ResultsFile = z.infer<typeof resultsSchema>;

/** SHA-256 of the case's labels as canonical JSON. */
export function labelHash(c: EvalCase): string {
  return createHash("sha256").update(canonicalJson(c.labels)).digest("hex");
}

/**
 * The Route with `low_confidence` taken out. Low confidence only lifts an Auto Run to Approval and
 * an Auto Run carries no Reason codes, so an Approval whose only code is `low_confidence` was Auto.
 *
 * The Draft checks (policy grounding, order grounding, the commitment guard) run only on an Auto
 * Run, so a Run lifted by low confidence was never checked by them. Its Route without
 * `low_confidence` is Auto as far as anything recorded shows; had it been Auto, those checks might
 * have made it Approval or Escalate.
 */
export function routeWithoutLowConfidence(result: Pick<AgentResult, "route" | "reasonCodes">): Route {
  const [only, ...rest] = result.reasonCodes;
  return result.route === "approval" && only === "low_confidence" && rest.length === 0 ? "auto" : result.route;
}

/** `scored` is the run scored against the same cases, in the same order. */
export function buildResults({
  cases,
  report,
  scored,
  ranAt,
}: {
  cases: readonly EvalCase[];
  report: EvalReport;
  scored: Pick<ScoredRun, "caseMisses">;
  ranAt: Date;
}): ResultsFile {
  const misses = scored.caseMisses;
  return resultsSchema.parse({
    ranAt: ranAt.toISOString(),
    modelId: report.modelId,
    cases: report.cases.map((r, i): CaseResult => {
      const c = cases[i]!;
      if (c.id !== r.caseId) throw new Error(`the report's case ${i + 1} is ${r.caseId}, not ${c.id}`);
      const ran = r.run.kind === "completed" ? r.run.result : null;
      return {
        id: c.id,
        outcome: ran?.outcome ?? (r.run.kind as "cache_miss" | "failed"),
        confidence: ran?.confidence ?? null,
        intents: ran?.intents ?? [],
        codes: ran?.reasonCodes ?? [],
        route: ran?.route ?? null,
        routeWithoutLowConfidence: ran === null ? null : routeWithoutLowConfidence(ran),
        costMicros: r.costMicros,
        judgeCostMicros: r.judgeCostMicros,
        judgeScore: r.judge?.kind === "scored" ? r.judge.score.overall : null,
        misses: [...(misses[i] ?? [])],
        labelHash: labelHash(c),
      };
    }),
  });
}

/** The results file, or null when there is none yet. */
export function readResults(file: string): ResultsFile | null {
  const text = readTextIfExists(file);
  if (text === null) return null;
  return resultsSchema.parse(JSON.parse(text));
}

/** How the labels moved since the previous results file. */
export interface LabelChanges {
  /** When the previous results were written. */
  since: string;
  /** Cases in both whose labels differ. */
  changed: string[];
  /** Cases the previous results did not have. */
  added: string[];
  /** Cases the previous results had that are gone. */
  dropped: string[];
}

/** Null when there are no previous results to compare with. */
export function labelChanges(previous: ResultsFile | null, cases: readonly EvalCase[]): LabelChanges | null {
  if (previous === null) return null;
  const before = new Map(previous.cases.map((r) => [r.id, r.labelHash]));
  const now = new Set(cases.map((c) => c.id));
  return {
    since: previous.ranAt,
    changed: cases.filter((c) => before.has(c.id) && before.get(c.id) !== labelHash(c)).map((c) => c.id),
    added: cases.filter((c) => !before.has(c.id)).map((c) => c.id),
    dropped: previous.cases.filter((r) => !now.has(r.id)).map((r) => r.id),
  };
}

export interface ReportInput {
  ranAt: Date;
  cases: readonly EvalCase[];
  report: EvalReport;
  scored: ScoredRun;
  /** The threshold the Runs were routed with. */
  confidenceThreshold: number;
  labelChanges: LabelChanges | null;
  /** Fresh runs since the previous results. */
  handReruns: readonly HandRerun[];
}

const day = (iso: string | Date) => (typeof iso === "string" ? iso : iso.toISOString()).slice(0, 10);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const ids = (list: readonly string[]) => list.map((id) => `\`${id}\``).join(", ");

/** REPORT.md for a full backtest. */
export function renderReport(input: ReportInput): string {
  const { report, scored } = input;
  const { metrics } = scored;
  const gateLine =
    scored.gateMisses.length === 0 ? "**Gate: pass.** Every gated metric met its target." : `**Gate: FAIL.** ${plural(scored.gateMisses.length, "target")} missed.`;
  return [
    "# Backtest report",
    "",
    `Run on ${day(input.ranAt)} with \`${report.modelId}\` over ${plural(input.cases.length, "eval case")}.`,
    "",
    gateLine,
    "",
    "## Metrics",
    "",
    ...metricsTable(metrics, scored.gateMisses),
    "",
    judgeLine(scored),
    "",
    "## Cost",
    "",
    ...costLines(report, metrics),
    "",
    "## Cases that missed",
    "",
    ...missedCases(report, scored),
    "",
    "## Hand re-runs",
    "",
    ...(input.handReruns.length === 0
      ? ["None since the previous results."]
      : input.handReruns.map((r) => `- ${day(r.at)}: ${r.caseIds === null ? "cases not recorded" : ids(r.caseIds)} (${usd(r.costMicros)})`)),
    "",
    "## Labels changed",
    "",
    ...labelLines(input.labelChanges),
    "",
    "## Confidence threshold",
    "",
    `Runs were routed with a confidence threshold of ${input.confidenceThreshold}.`,
    "",
    "Curve: not swept yet.",
    "",
  ].join("\n");
}

function metricsTable(m: EvalMetrics, misses: readonly GateMiss[]): string[] {
  const missed = new Set(misses.map((x) => x.check));
  const row = (metric: string, actual: string, target: string, verdict: string) => `| ${metric} | ${actual} | ${target} | ${verdict} |`;
  return [
    row("Metric", "Result", "Target", ""),
    "| --- | --- | --- | --- |",
    ...gateChecks(m).map((c) => row(c.check, c.actual, c.target, missed.has(c.check) ? "miss" : "ok")),
    row("Action accuracy", formatRate(m.actionAccuracy), "not gated", ""),
    row("tool hits", formatRate(m.toolHits), "not gated", ""),
    row("Policy-section hits", formatRate(m.policySectionHits), "not gated", ""),
    row("auto-resolve rate", formatRate(m.autoResolve), "not gated", ""),
    row("stray citations", `${m.strayCitations}`, "not gated", ""),
  ];
}

function judgeLine({ metrics, agreement }: ScoredRun): string {
  if (metrics.judge === null || agreement === null) return "Judge: no reply was judged.";
  const scores = metrics.judge.mean === null ? "no reply scored" : `mean ${metrics.judge.mean.toFixed(2)}, lowest ${metrics.judge.lowest}, over ${plural(metrics.judge.scored, "reply")}`;
  const agreed = formatAgreement(agreement);
  return `Judge: ${scores}. ${agreed.charAt(0).toUpperCase()}${agreed.slice(1)}.`;
}

function costLines(report: EvalReport, m: EvalMetrics): string[] {
  const calls = report.cases.reduce((n, r) => n + r.cacheHits + r.modelCalls, 0);
  const { spend } = report;
  return [
    spend === null
      ? "- Projected: not metered."
      : `- Projected before the run: ${usd(spend.projection.projectedMicros)} for ${plural(spend.projection.uncachedRuns, "uncached Run")}.`,
    spend === null
      ? "- Spent: nothing."
      : `- Spent by this run: ${usd(spend.spentMicros)} on ${plural(report.cases.reduce((n, r) => n + r.modelCalls, 0), "model call")}.`,
    m.cost === null
      ? "- The backtest with nothing cached: not measured."
      : `- The backtest with nothing cached: ${usd(m.cost.totalMicros)}, ${usd(m.cost.meanPerRunMicros)} mean per Run.`,
    `- Cache hits: ${m.cacheHits} of ${plural(calls, "model call")}.`,
  ];
}

function missedCases(report: EvalReport, scored: ScoredRun): string[] {
  const lines = report.cases.flatMap((r, i) => {
    const misses = scored.caseMisses[i] ?? [];
    if (misses.length === 0) return [];
    const why = r.run.kind === "failed" ? ` (${r.run.error})` : "";
    return [`- \`${r.caseId}\`: ${misses.join("; ")}${why}`];
  });
  return lines.length === 0 ? ["None."] : lines;
}

function labelLines(changes: LabelChanges | null): string[] {
  if (changes === null) return ["No earlier results to compare labels with."];
  const { since, changed, added, dropped } = changes;
  return [
    `${plural(changed.length, "label")} changed since the results of ${day(since)}${changed.length === 0 ? "." : `: ${ids(changed)}.`}`,
    ...(added.length === 0 ? [] : [`${plural(added.length, "case")} added: ${ids(added)}.`]),
    ...(dropped.length === 0 ? [] : [`${plural(dropped.length, "case")} dropped: ${ids(dropped)}.`]),
  ];
}
