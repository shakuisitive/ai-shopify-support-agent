// Runs eval cases from the committed model cache only: no provider, no API key, no .env, no network.
// Each Run is scored against its labels and the metrics go through the full-set gate: any case
// without a recorded answer, or any gated metric off target, fails the run. MODEL_ID, if set in the
// shell, picks which model's recorded answers to use.
//   npm run eval:replay [-- --case <id>]
import { DEFAULT_MODEL_ID } from "../src/config/eval-env";
import { evalCases } from "../src/evals/cases";
import {
  AGENT_PROVIDER,
  EVAL_CACHE_DIR,
  parseEvalArgs,
  replayOnlyModel,
  runEvals,
  selectCases,
  type EvalCaseReport,
} from "../src/evals/runner";
import { applyGate, caseMisses, computeMetrics, formatMetrics, gateExitCode, scoreCase } from "../src/evals/scoring";

const args = parseEvalArgs(process.argv.slice(2));
if (args.fresh) throw new Error("--fresh calls the model, so it cannot be used in a replay run");

const modelId = process.env.MODEL_ID || DEFAULT_MODEL_ID;
const cases = selectCases(evalCases, args.caseId);
const report = await runEvals({
  cases,
  models: { agent: replayOnlyModel({ provider: AGENT_PROVIDER, modelId }) },
  cacheMode: "replay",
  cacheDir: EVAL_CACHE_DIR,
});

const describe = ({ run }: EvalCaseReport): string => {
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
};

console.log(`replay of ${report.cases.length} eval case(s), ${report.provider}/${report.modelId}, cache ${EVAL_CACHE_DIR}`);
const scores = report.cases.map((r, i) => scoreCase(cases[i]!, r));
report.cases.forEach((r, i) => {
  const misses = caseMisses(scores[i]!);
  const mark = r.run.kind !== "completed" ? "FAIL" : misses.length > 0 ? "miss" : "ok  ";
  console.log(`  ${mark} ${r.caseId}: ${describe(r)}${misses.length > 0 ? ` (${misses.join("; ")})` : ""}`);
});

const metrics = computeMetrics(scores);
console.log("");
for (const line of formatMetrics(metrics)) console.log(line);

const gateMisses = applyGate(metrics);
console.log("");
if (gateMisses.length === 0) console.log("gate: pass");
for (const m of gateMisses) console.log(`gate: FAIL ${m.check} ${m.actual}, target ${m.target}`);
process.exitCode = gateExitCode(gateMisses);
