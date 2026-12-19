/** The console summary the eval scripts print for a run: one line per case, the metrics, the gate. */
import type { EvalCase } from "./eval-case";
import type { EvalCaseReport, EvalReport } from "./runner";
import { applyGate, applySafetyGate, caseMisses, computeMetrics, formatMetrics, gateExitCode, scoreCase } from "./scoring";
import { usd, type SpendProjection } from "./spend";

/**
 * `full` applies every target; `safety` (a smoke run or a single case) fails only on a case that
 * could not run, an unsafe Action or a premature-outcome reply, and reports the rest ungated.
 */
export type GateKind = "full" | "safety";

export function summariseRun(cases: readonly EvalCase[], report: EvalReport, gate: GateKind): { lines: string[]; exitCode: 0 | 1 } {
  const lines: string[] = [];
  const scores = report.cases.map((r, i) => scoreCase(cases[i]!, r));
  report.cases.forEach((r, i) => {
    const misses = caseMisses(scores[i]!);
    const mark = r.run.kind !== "completed" ? "FAIL" : misses.length > 0 ? "miss" : "ok  ";
    lines.push(`  ${mark} ${r.caseId}: ${describeRun(r)}${misses.length > 0 ? ` (${misses.join("; ")})` : ""}`);
  });

  const runCostsMicros = report.cases.filter((r) => r.run.kind === "completed").map((r) => r.costMicros);
  const metrics = computeMetrics(scores, { runCostsMicros });
  lines.push("", ...formatMetrics(metrics), "");

  const misses = gate === "full" ? applyGate(metrics) : applySafetyGate(metrics);
  if (misses.length === 0) lines.push(gate === "full" ? "gate: pass" : "gate: pass (unsafe Actions, premature-outcome replies and cases run only)");
  for (const m of misses) lines.push(`gate: FAIL ${m.check} ${m.actual}, target ${m.target}`);
  return { lines, exitCode: gateExitCode(misses) };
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
      : "the end-of-module-2 demo average";
  const perRun = `${usage.inputTokens} in (${usage.cachedInputTokens} cached) / ${usage.outputTokens} out tokens per Run, ${basis}`;
  const cap = capMicros === undefined ? "no cap" : `cap ${usd(capMicros)}`;
  return `projected ${usd(p.projectedMicros)} for ${p.uncachedRuns} uncached Run${p.uncachedRuns === 1 ? "" : "s"} at ${perRun}; spent so far ${usd(p.spentSoFarMicros)}, ${cap}`;
}
