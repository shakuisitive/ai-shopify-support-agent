// Runs eval cases from the committed model cache only: no provider, no API key, no .env, no network,
// no database.
// The replies of judge cases that would be sent get the judge's recorded score, compared with the
// committed hand scores when there are any. Each Run is scored against its labels and the metrics
// go through the full-set gate: any case or judge score without a recorded answer, or any gated
// metric off target, fails the run. With --case, only a case that could not run, an unsafe Action,
// a pending-outcome reply or a reply that states an unplanned change as done fails it. Prints the recorded cost of the cached answers and adds
// nothing to the spend ledger. MODEL_ID, if set in the shell, picks which model's recorded answers
// to use.
//   npm run eval:replay [-- --case <id>]
import { DEFAULT_MODEL_ID } from "../src/config/eval-env";
import { priceTable } from "../src/config/prices";
import { HAND_SCORES_FILE, readHandScores } from "../src/evals/calibration";
import { evalCases } from "../src/evals/cases";
import { summariseRun } from "../src/evals/run-summary";
import { AGENT_PROVIDER, EVAL_CACHE_DIR, parseEvalArgs, replayOnlyModel, runEvals, selectCases } from "../src/evals/runner";
import { usd } from "../src/evals/spend";

const args = parseEvalArgs(process.argv.slice(2));
if (args.fresh) throw new Error("--fresh calls the model, so it cannot be used in a replay run");
if (args.force) throw new Error("--force overrides the spend cap, which a replay run never reaches");

const modelId = process.env.MODEL_ID || DEFAULT_MODEL_ID;
const cases = selectCases(evalCases, args.caseId);
const replayModel = replayOnlyModel({ provider: AGENT_PROVIDER, modelId });
const report = await runEvals({
  cases,
  models: { agent: replayModel, judge: replayModel },
  cacheMode: "replay",
  cacheDir: EVAL_CACHE_DIR,
  prices: priceTable,
});

console.log(`replay of ${report.cases.length} eval case(s), ${report.provider}/${report.modelId}, cache ${EVAL_CACHE_DIR}`);
const { lines, exitCode } = summariseRun(cases, report, args.caseId === undefined ? "full" : "safety", readHandScores(HAND_SCORES_FILE));
for (const line of lines) console.log(line);
console.log(`recorded cost of the cached answers ${usd(report.recordedCostMicros)} (prices ${priceTable.version}); nothing spent, nothing added to the ledger`);
process.exitCode = exitCode;
