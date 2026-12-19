// Runs eval cases from the committed model cache only: no provider, no API key, no network. Any case
// without a recorded answer fails the run.
//   npm run eval:replay [-- --case <id>]
import { loadEvalEnv } from "../src/config/eval-env";
import { evalCases } from "../src/evals/cases";
import { EVAL_CACHE_DIR, parseEvalArgs, replayOnlyModel, runEvals, selectCases, type EvalCaseReport } from "../src/evals/runner";

/** The provider name the OpenAI Responses models record their answers under. */
const OPENAI_RESPONSES = "openai.responses";

const args = parseEvalArgs(process.argv.slice(2));
if (args.fresh) throw new Error("--fresh calls the model, so it cannot be used in a replay run");

const { MODEL_ID } = loadEvalEnv();
const report = await runEvals({
  cases: selectCases(evalCases, args.caseId),
  models: { agent: replayOnlyModel({ provider: OPENAI_RESPONSES, modelId: MODEL_ID }) },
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
