/**
 * What a full backtest leaves in git: a machine-readable results file, per eval case, and REPORT.md,
 * the only source of the numbers quoted elsewhere. Both are built here from the run and its scores;
 * the script that writes them is a thin wrapper.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { INTENTS, OUTCOMES, REASON_CODES, ROUTES, type AgentResult } from "../agent/result";
import { formatAgreement } from "./calibration";
import { formatSweep, type ConfidenceSweep } from "./confidence-sweep";
import type { EvalCase } from "./eval-case";
import { gatedJudgeScore, judgeScoresOf } from "./judge-gate";
import { canonicalJson } from "./model-cache";
import { slug } from "./orders";
import { readTextIfExists } from "./read-text";
import { describeRejudges, type ScoredRun } from "./run-summary";
import type { EvalReport } from "./runner";
import { formatRate, gateChecks, guardExpected, type EvalMetrics, type GateMiss } from "./scoring";
import { usd, type HandRerun } from "./spend";

/** The committed results of the latest full backtest, relative to the repo root. */
export const EVAL_RESULTS_FILE = "evals/results.json";

/** The committed report of the latest full backtest, relative to the repo root. */
export const EVAL_REPORT_FILE = "evals/REPORT.md";
/** The hand-written account of the backtest that REPORT.md links to; no run writes it. */
export const EVAL_FINDINGS_FILE = "evals/FINDINGS.md";

const route = z.enum(ROUTES);
const micros = z.number().nonnegative();
const decision = z.strictObject({ route, codes: z.array(z.enum(REASON_CODES)) });

const caseResultSchema = z.strictObject({
  id: slug,
  /** The Run's outcome, or why the case could not run. */
  outcome: z.enum([...OUTCOMES, "cache_miss", "failed"]),
  /** Classify's confidence; null when the case did not run or Classify gave none. */
  confidence: z.number().min(0).max(1).nullable(),
  intents: z.array(z.enum(INTENTS)),
  codes: z.array(z.enum(REASON_CODES)),
  route: route.nullable(),
  /** The labeled Route, so the confidence sweep can tell when a Route is too lax. */
  labeledRoute: route,
  /** Proposed Actions the label does not allow; no confidence threshold changes them. 0 when the case did not run. */
  disallowedActions: z.number().int().nonnegative(),
  /** Only on `commitment-guard` cases: whether the label expects `unbacked_commitment`. */
  guardExpected: z.boolean().nullable(),
  /**
   * The Route and codes on each side of the confidence threshold, the Draft checks included, so the
   * threshold can be swept without re-running anything. Null when no threshold changes the Route.
   */
  thresholdSides: z.strictObject({ confident: decision, unsure: decision }).nullable(),
  /** What the Run cost had nothing been cached. */
  costMicros: micros,
  judgeCostMicros: micros,
  /** The 1–5 judge score the gate used (the median when re-judged); null when the reply was not judged. */
  judgeScore: z.number().int().min(1).max(5).nullable(),
  /** Every score of a reply judged more than once, first one first; absent otherwise. */
  judgeScores: z.array(z.number().int().min(1).max(5)).optional(),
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

const sidesOf = (sides: AgentResult["thresholdSides"]): CaseResult["thresholdSides"] =>
  sides === null
    ? null
    : {
        confident: { route: sides.confident.route, codes: sides.confident.reasonCodes },
        unsure: { route: sides.unsure.route, codes: sides.unsure.reasonCodes },
      };

/** `scored` is the run scored against the same cases, in the same order. */
export function buildResults({
  cases,
  report,
  scored,
  ranAt,
}: {
  cases: readonly EvalCase[];
  report: EvalReport;
  scored: Pick<ScoredRun, "scores" | "caseMisses">;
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
      const score = scored.scores[i];
      return {
        id: c.id,
        outcome: ran?.outcome ?? (r.run.kind as "cache_miss" | "failed"),
        confidence: ran?.confidence ?? null,
        intents: ran?.intents ?? [],
        codes: ran?.reasonCodes ?? [],
        route: ran?.route ?? null,
        labeledRoute: c.labels.route,
        disallowedActions: score?.ran === true ? score.disallowedActions : 0,
        guardExpected: guardExpected(c),
        thresholdSides: ran === null ? null : sidesOf(ran.thresholdSides),
        costMicros: r.costMicros,
        judgeCostMicros: r.judgeCostMicros,
        judgeScore: r.judge?.kind === "scored" ? gatedJudgeScore(r.judge) : null,
        ...(r.judge?.kind === "scored" && r.judge.rejudges !== undefined ? { judgeScores: judgeScoresOf(r.judge) } : {}),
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
  /** The sweep over this run's results. */
  sweep: ConfidenceSweep;
  labelChanges: LabelChanges | null;
  /** Fresh runs since the previous results. */
  handReruns: readonly HandRerun[];
}

const day = (iso: string | Date) => (typeof iso === "string" ? iso : iso.toISOString()).slice(0, 10);
/** A count with its noun, "reply" becoming "replies". */
const plural = (n: number, word: string) => `${n} ${n === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;
const ids = (list: readonly string[]) => list.map((id) => `\`${id}\``).join(", ");

/**
 * REPORT.md for a full backtest. It is rewritten on every run, so the hand-written account of what
 * the numbers mean lives beside it in FINDINGS.md, which it links to.
 */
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
    "What these numbers mean, and the findings and fixes behind them, are in [FINDINGS.md](FINDINGS.md).",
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
    ...formatSweep(input.sweep),
    "",
    "The threshold is tuned on the same eval cases it is reported on, so these numbers flatter it: no held-out cases check the pick.",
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

function judgeLine({ metrics, agreement, rawJudge, rejudged, judged }: ScoredRun): string {
  if (metrics.judge === null || agreement === null) return "Judge: no reply was judged.";
  const scores = metrics.judge.mean === null ? "no reply scored" : `mean ${metrics.judge.mean.toFixed(2)}, lowest ${metrics.judge.lowest}, over ${plural(metrics.judge.scored, "reply")}`;
  const agreed = formatAgreement(agreement);
  const rejudges = describeRejudges({ rawJudge, rejudged, judged });
  const again =
    rejudges === null ? "" : ` A reply scored below the gate is judged twice more on the same text and the lowest-score gate uses the median; the mean and agreement use first scores; ${rejudges}.`;
  return `Judge: ${scores}.${again} ${agreed.charAt(0).toUpperCase()}${agreed.slice(1)}.`;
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
