// The full backtest: every eval case live on the configured model through the model cache, with the
// deterministic checks, the judge on the replies of judge cases that would be sent, and the full-set
// gate. Metered like any live run. When every case ran, cache entries no case used are deleted; no
// other run deletes entries. Writes the committed results file and REPORT.md, refusing to write
// either if it would hold an address, key or token, and prints the confidence sweep over the new
// results. With LMNR_PROJECT_API_KEY set, the Runs and their checks also go to Laminar; the gate
// ignores it. Fails on any gate miss.
//   npm run eval:full [-- --fresh] [--force]
//   --fresh      call the model even for cached answers, and record the new ones
//   --force      run even when the projection would take the ledger past the cap
import { writeFileSync } from "node:fs";
import { createOpenAI } from "@ai-sdk/openai";
import { agentConfig } from "../src/agent/config";
import { loadEvalEnv, requireOpenAiKey } from "../src/config/eval-env";
import { priceTable } from "../src/config/prices";
import { HAND_SCORES_FILE, readHandScores } from "../src/evals/calibration";
import { evalCases } from "../src/evals/cases";
import { findCommittedSecret } from "../src/evals/committed-secrets";
import { formatSweep, sweepConfidence } from "../src/evals/confidence-sweep";
import { pruneCache } from "../src/evals/model-cache";
import { buildResults, EVAL_REPORT_FILE, EVAL_RESULTS_FILE, labelChanges, readResults, renderReport } from "../src/evals/report";
import { describeLaminar } from "../src/evals/laminar";
import { describeProjection, scoreRun, summariseRun } from "../src/evals/run-summary";
import { AGENT_PROVIDER, cacheKeysInUse, EVAL_CACHE_DIR, parseEvalArgs, runEvals, type EvalReport } from "../src/evals/runner";
import { capMicrosOf, readHandReruns, SPEND_LEDGER_FILE, SpendCapError, usd } from "../src/evals/spend";

const args = parseEvalArgs(process.argv.slice(2));
if (args.caseId !== undefined) throw new Error("--case runs one case, but the full backtest needs every case; use npm run eval -- --case <id>");
const env = loadEvalEnv();
const capMicros = capMicrosOf(env.MODEL_SPEND_CAP_USD);
const cases = evalCases;

// The Responses API model, the same construction recorded answers are keyed under. The judge uses
// the same model, so its answers are priced and cached alike.
const model = createOpenAI({ apiKey: requireOpenAiKey(env) })(env.MODEL_ID);
if (model.provider !== AGENT_PROVIDER) throw new Error(`expected provider ${AGENT_PROVIDER}, got ${model.provider}; replay would never find these answers`);

const handScores = readHandScores(HAND_SCORES_FILE);
const previous = readResults(EVAL_RESULTS_FILE);
const handReruns = readHandReruns(SPEND_LEDGER_FILE, previous?.ranAt ?? null);
const cacheMode = args.fresh ? "fresh" : "live";
console.log(`full ${cacheMode} backtest of ${cases.length} eval cases, ${model.provider}/${model.modelId}, cache ${EVAL_CACHE_DIR}`);

let report: EvalReport | undefined;
try {
  report = await runEvals({
    cases,
    models: { agent: model, judge: model },
    cacheMode,
    cacheDir: EVAL_CACHE_DIR,
    prices: priceTable,
    spend: {
      ledgerFile: SPEND_LEDGER_FILE,
      ...(capMicros === undefined ? {} : { capMicros }),
      force: args.force,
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
  const { spend } = report;
  for (const line of summariseRun(cases, report, "full", handScores).lines) console.log(line);
  const calls = report.cases.reduce((n, r) => n + r.modelCalls, 0);
  const cap = spend.capMicros === undefined ? "" : ` of the ${usd(spend.capMicros)} cap${spend.forced ? " (forced past it)" : ""}`;
  console.log(`spent ${usd(spend.spentMicros)} on ${calls} model call(s); project total ${usd(spend.totalMicros)}${cap}`);
  console.log(describeLaminar(report.laminar));

  const inUse = cacheKeysInUse(report);
  if (inUse === null) {
    console.log("cache not pruned: a case or judge call did not finish");
  } else {
    const removed = pruneCache(EVAL_CACHE_DIR, inUse);
    console.log(`pruned ${removed.length} unused cache entr${removed.length === 1 ? "y" : "ies"}`);
  }

  // Stamped after the run, so its own ledger entry is not taken for a later hand re-run.
  const ranAt = new Date();
  const scored = scoreRun(cases, report, "full", handScores);
  const results = buildResults({ cases, report, scored, ranAt });
  const sweep = sweepConfidence(results);
  for (const line of formatSweep(sweep)) console.log(line);
  const files = [
    { file: EVAL_RESULTS_FILE, text: `${JSON.stringify(results, null, 2)}\n` },
    {
      file: EVAL_REPORT_FILE,
      text: renderReport({
        ranAt,
        cases,
        report,
        scored,
        confidenceThreshold: agentConfig.confidenceThreshold,
        sweep,
        labelChanges: labelChanges(previous, cases),
        handReruns,
      }),
    },
  ];
  for (const { file, text } of files) {
    const secret = findCommittedSecret(text);
    if (secret !== null) throw new Error(`${file} would hold ${secret}; nothing written`);
  }
  for (const { file, text } of files) writeFileSync(file, text);
  console.log(`wrote ${files.map((f) => f.file).join(" and ")}`);
  process.exitCode = scored.gateMisses.length === 0 ? 0 : 1;
}
