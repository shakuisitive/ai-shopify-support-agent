// Runs eval cases from the committed model cache only: no provider, no API key, no .env, no network.
// Any case without a recorded answer fails the run. MODEL_ID, if set in the shell, picks which
// model's recorded answers to use.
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

const args = parseEvalArgs(process.argv.slice(2));
if (args.fresh) throw new Error("--fresh calls the model, so it cannot be used in a replay run");

const modelId = process.env.MODEL_ID || DEFAULT_MODEL_ID;
const report = await runEvals({
  cases: selectCases(evalCases, args.caseId),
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
for (const c of report.cases) console.log(`  ${c.run.kind === "completed" ? "ok  " : "FAIL"} ${c.caseId}: ${describe(c)}`);

const notRun = report.cases.filter((c) => c.run.kind !== "completed");
const hits = report.cases.reduce((sum, c) => sum + c.cacheHits, 0);
console.log(`${report.cases.length - notRun.length} ran, ${notRun.length} could not run, ${hits} cached answers used`);
if (notRun.length > 0) process.exitCode = 1;
