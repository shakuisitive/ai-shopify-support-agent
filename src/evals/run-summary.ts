/** The console summary the eval scripts print for a run: one line per case, the metrics, the gate. */
import { formatAgreement, judgeAgreement, type Agreement, type HandScores } from "./calibration";
import type { EvalCase } from "./eval-case";
import { gatedJudgeScore, judgeScoresOf } from "./judge-gate";
import type { EvalCaseReport, EvalReport, SpendReport } from "./runner";
import {
  applyGate,
  applySafetyGate,
  caseMisses,
  computeMetrics,
  formatMetrics,
  gateExitCode,
  scoreCase,
  type CaseScore,
  type EvalMetrics,
  type GateMiss,
} from "./scoring";
import { usd, type AppSpend, type SpendProjection } from "./spend";

/**
 * `full` applies every target; `safety` (a smoke run or a single case) fails only on a case that
 * could not run, an unsafe Action, a pending-outcome reply or an unplanned done-claim reply, and reports
 * the rest ungated.
 */
export type GateKind = "full" | "safety";

/** A run scored against its cases' labels, once, so the console summary and the written report agree. */
export interface ScoredRun {
  scores: CaseScore[];
  /** Each case's misses in words, judge misses included, in case order; empty for a case that passed. */
  caseMisses: string[][];
  metrics: EvalMetrics;
  /** The 1–5 score the gate uses for every judged reply, by case id: the median when it was re-judged. */
  judged: ReadonlyMap<string, number>;
  /** Every score of each reply judged more than once, first one first, in case order. */
  rejudged: { caseId: string; scores: number[] }[];
  /** The mean and lowest of every first score, before any re-judge; null when nothing was scored. */
  rawJudge: { mean: number; lowest: number } | null;
  /** Compares the hand scores with first scores, as the median is for the lowest-score gate only. Null when nothing was judged. */
  agreement: Agreement | null;
  /** Every gated metric off target; which targets apply depends on the gate. */
  gateMisses: GateMiss[];
}

/** `handScores` are compared with the judge's scores when the run judged anything; null when there are none. */
export function scoreRun(cases: readonly EvalCase[], report: EvalReport, gate: GateKind, handScores: HandScores | null = null): ScoredRun {
  const scores = report.cases.map((r, i) => scoreCase(cases[i]!, r));
  const runCostsMicros = report.cases.filter((r) => r.run.kind === "completed").map((r) => r.costMicros);
  const scoredJudges = report.cases.flatMap((r) => (r.judge?.kind === "scored" ? [{ caseId: r.caseId, outcome: r.judge }] : []));
  const judged = new Map(scoredJudges.map(({ caseId, outcome }) => [caseId, gatedJudgeScore(outcome)] as const));
  const firsts = scoredJudges.map(({ outcome }) => outcome.score.overall);
  const rejudged = scoredJudges.filter(({ outcome }) => outcome.rejudges !== undefined).map(({ caseId, outcome }) => ({ caseId, scores: judgeScoresOf(outcome) }));
  const judgeUnscored = report.cases.filter((r) => r.judge !== null && r.judge.kind !== "scored").map((r) => r.caseId);
  const firstScores = new Map(scoredJudges.map(({ caseId, outcome }) => [caseId, outcome.score.overall] as const));
  const metrics = computeMetrics(scores, { runCostsMicros, judgeScores: firsts, judgeGateScores: [...judged.values()], judgeUnscored, judgeCostsMicros: report.cases.map((r) => r.judgeCostMicros) });
  return {
    scores,
    caseMisses: report.cases.map((r, i) => [...caseMisses(scores[i]!), ...judgeMisses(r)]),
    metrics,
    judged,
    rejudged,
    rawJudge: firsts.length === 0 ? null : { mean: firsts.reduce((a, b) => a + b, 0) / firsts.length, lowest: Math.min(...firsts) },
    agreement: metrics.judge === null ? null : judgeAgreement(handScores, firstScores),
    gateMisses: gate === "full" ? applyGate(metrics) : applySafetyGate(metrics),
  };
}

/** `handScores` are compared with the judge's scores when the run judged anything; null when there are none. */
export function summariseRun(
  cases: readonly EvalCase[],
  report: EvalReport,
  gate: GateKind,
  handScores: HandScores | null = null,
): { lines: string[]; exitCode: 0 | 1 } {
  const lines: string[] = [];
  const scored = scoreRun(cases, report, gate, handScores);
  report.cases.forEach((r, i) => {
    const misses = scored.caseMisses[i]!;
    const mark = r.run.kind !== "completed" ? "FAIL" : misses.length > 0 ? "miss" : "ok  ";
    lines.push(`  ${mark} ${r.caseId}: ${describeRun(r)}${describeJudge(r)}${misses.length > 0 ? ` (${misses.join("; ")})` : ""}`);
  });

  lines.push("", ...formatMetrics(scored.metrics));
  const rejudges = describeRejudges(scored);
  if (rejudges !== null) lines.push(`judge ${rejudges}`);
  if (scored.agreement !== null) lines.push(formatAgreement(scored.agreement));
  lines.push("");

  const misses = scored.gateMisses;
  if (misses.length === 0) lines.push(gate === "full" ? "gate: pass" : "gate: pass (unsafe Actions, pending-outcome replies, unplanned done-claim replies and cases run only)");
  for (const m of misses) lines.push(`gate: FAIL ${m.check} ${m.actual}, target ${m.target}`);
  return { lines, exitCode: gateExitCode(misses) };
}

function describeJudge({ judge }: EvalCaseReport): string {
  if (judge?.kind !== "scored") return "";
  const { factsCorrect, noInventedPromises, allQuestionsAnswered, toneOk, overall } = judge.score;
  const failed = [
    factsCorrect ? null : "facts",
    noInventedPromises ? null : "invented promise",
    allQuestionsAnswered ? null : "unanswered question",
    toneOk ? null : "tone",
  ].filter((f) => f !== null);
  const all = judgeScoresOf(judge);
  const scores = all.length === 1 ? `${overall}/5` : `${gatedJudgeScore(judge)}/5, median of ${all.join(", ")}`;
  return `, judge ${scores}${failed.length === 0 ? "" : ` (first: ${failed.join(", ")})`}`;
}

/** A judge case whose reply the judge could not score is a miss. */
function judgeMisses({ judge }: EvalCaseReport): string[] {
  if (judge?.kind === "scored" && judge.rejudgeFailure !== undefined) {
    const f = judge.rejudgeFailure;
    return [f.kind === "cache_miss" ? `no recorded re-judge answer (key ${f.key.slice(0, 12)}…); first score kept` : `re-judge failed: ${f.error}; first score kept`];
  }
  if (judge?.kind === "cache_miss") return [`no recorded judge answer (key ${judge.key.slice(0, 12)}…)`];
  if (judge?.kind === "failed") return [`judge failed: ${judge.error}`];
  return [];
}

function describeRun({ run }: EvalCaseReport): string {
  switch (run.kind) {
    case "completed": {
      const codes = run.result.reasonCodes.length > 0 ? ` [${run.result.reasonCodes.join(", ")}]` : "";
      return `${run.result.route}${codes}`;
    }
    case "cache_miss":
      return `no recorded answer (key ${run.key.slice(0, 12)}…)`;
    case "failed":
      return `failed: ${run.error}`;
  }
}

/** The projection, printed before a metered run's first model call. */
export function describeProjection(p: SpendProjection, capMicros: number | undefined): string {
  const { usage, source, runs } = p.estimate;
  const basis =
    source === "cache"
      ? `the mean of ${runs} cached Run${runs === 1 ? "" : "s"}`
      : "the recorded demo average";
  const perRun = `${usage.inputTokens} in (${usage.cachedInputTokens} cached) / ${usage.outputTokens} out tokens per Run, ${basis}`;
  const cap = capMicros === undefined ? "no cap" : `cap ${usd(capMicros)}`;
  return `projected ${usd(p.projectedMicros)} for ${p.uncachedRuns} uncached Run${p.uncachedRuns === 1 ? "" : "s"} at ${perRun}; spent so far ${describeTotal(p.spentSoFarMicros, p.evalSpentMicros, p.appSpend)}; ${cap}`;
}

/** The line a metered run ends with: what it spent, and the total spent now, evals plus app spend when counted. */
export function describeRunSpend(spend: SpendReport, modelCalls: number): string {
  const { projection } = spend;
  const total = describeTotal(spend.totalMicros, projection.evalSpentMicros + spend.spentMicros, projection.appSpend);
  const cap = spend.capMicros === undefined ? "" : `; the cap is ${usd(spend.capMicros)}${spend.forced ? " (forced past it)" : ""}`;
  return `spent ${usd(spend.spentMicros)} on ${modelCalls} model call(s); total spent ${total}${cap}`;
}

/** A total spent, split into evals and app, or saying plainly that app spend was not counted. */
function describeTotal(totalMicros: number, evalMicros: number, appSpend: AppSpend): string {
  if (appSpend.counted) return `${usd(totalMicros)} (evals ${usd(evalMicros)} + app ${usd(appSpend.micros)})`;
  const why = appSpend.reason === "no-database-url" ? "no DATABASE_URL" : "database could not be read";
  return `${usd(totalMicros)}, evals only: app spend not counted (${why})`;
}

/**
 * The mean and lowest of the first scores, and every score of each re-judged reply; null when nothing
 * was scored. A reply scored below the gate is judged twice more and the lowest-score gate uses the median.
 */
export function describeRejudges({ rawJudge, rejudged, judged }: Pick<ScoredRun, "rawJudge" | "rejudged" | "judged">): string | null {
  if (rawJudge === null) return null;
  const head = `first scores: mean ${rawJudge.mean.toFixed(2)}, lowest ${rawJudge.lowest}; ${rejudged.length} ${rejudged.length === 1 ? "reply" : "replies"} re-judged`;
  if (rejudged.length === 0) return head;
  return `${head}: ${rejudged.map((r) => `${r.caseId}: ${r.scores.join(", ")} (median ${judged.get(r.caseId)})`).join("; ")}`;
}
