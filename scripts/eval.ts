// Runs the smoke eval cases live on the configured model through the model cache: cached answers are
// reused, missing ones are bought and recorded. Deterministic checks only, no judge. The run is
// metered: the projected cost is printed and checked against MODEL_SPEND_CAP_USD before the first
// model call, and the actual cost is added to .spend/ledger.jsonl after. The total spent is the
// ledger plus the app's model spend read from DATABASE_URL; with no DATABASE_URL, or a database that
// does not answer within a few seconds, it says app spend was not counted and uses the ledger alone.
// Fails on a case that could not run, an unsafe Action, a pending-outcome reply or a reply that
// states an unplanned change as done; the other metrics are reported ungated.
// With LMNR_PROJECT_API_KEY set, the Runs and their checks also go to Laminar; the gate ignores it.
//   npm run eval [-- --case <id>] [--fresh] [--force]
//   --case <id>  run that one eval case, smoke or not
//   --fresh      call the model even for cached answers, and record the new ones
//   --force      run even when the projection would take the total spent past the cap
import { createOpenAI } from "@ai-sdk/openai";
import { loadEvalEnv, requireOpenAiKey } from "../src/config/eval-env";
import { priceTable } from "../src/config/prices";
import { appSpendFromDatabaseUrl } from "../src/evals/app-spend";
import { evalCases } from "../src/evals/cases";
import { describeLaminar } from "../src/evals/laminar";
import { describeProjection, describeRunSpend, summariseRun } from "../src/evals/run-summary";
import { AGENT_PROVIDER, EVAL_CACHE_DIR, parseEvalArgs, runEvals, selectCases, type EvalReport } from "../src/evals/runner";
import { capMicrosOf, SPEND_LEDGER_FILE, SpendCapError } from "../src/evals/spend";

const args = parseEvalArgs(process.argv.slice(2));
const env = loadEvalEnv();
const capMicros = capMicrosOf(env.MODEL_SPEND_CAP_USD);
const cases = args.caseId === undefined ? evalCases.filter((c) => c.tags.includes("smoke")) : selectCases(evalCases, args.caseId);

// The Responses API model, the same construction recorded answers are keyed under. Sampling and
// retries are set by the agent itself: no temperature, reasoning effort none, no retries.
const agent = createOpenAI({ apiKey: requireOpenAiKey(env) })(env.MODEL_ID);
if (agent.provider !== AGENT_PROVIDER) throw new Error(`expected provider ${AGENT_PROVIDER}, got ${agent.provider}; replay would never find these answers`);

const cacheMode = args.fresh ? "fresh" : "live";
console.log(`${cacheMode} run of ${cases.length} eval case(s), ${agent.provider}/${agent.modelId}, cache ${EVAL_CACHE_DIR}`);

let report: EvalReport | undefined;
try {
  report = await runEvals({
    cases,
    models: { agent },
    cacheMode,
    cacheDir: EVAL_CACHE_DIR,
    prices: priceTable,
    spend: {
      ledgerFile: SPEND_LEDGER_FILE,
      ...(capMicros === undefined ? {} : { capMicros }),
      force: args.force,
      appSpend: () => appSpendFromDatabaseUrl(env.DATABASE_URL),
      onProjected: (projection) => console.log(describeProjection(projection, capMicros)),
    },
    laminar: { projectApiKey: env.LMNR_PROJECT_API_KEY },
  });
} catch (error) {
  if (!(error instanceof SpendCapError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}

if (report?.spend) {
  const { lines, exitCode } = summariseRun(cases, report, "safety");
  for (const line of lines) console.log(line);
  const { spend } = report;
  const calls = report.cases.reduce((n, r) => n + r.modelCalls, 0);
  console.log(describeRunSpend(spend, calls));
  console.log(describeLaminar(report.laminar));
  process.exitCode = exitCode;
}
