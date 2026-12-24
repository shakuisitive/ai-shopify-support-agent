// The confidence sweep over the latest full backtest: for each threshold from 0.50 to 0.95, every
// case's Route is worked out again from its recorded confidence and its recorded Route on each side
// of the threshold. Reads only the committed results file: no model, no key, no network, $0. Prints
// the curve and the lowest safe threshold plus 0.05. A new threshold is written into the agent
// config by hand, then eval:full refreshes the answers it changes.
//   npm run eval:sweep
import { agentConfig } from "../src/agent/config";
import { formatSweep, sweepConfidence } from "../src/evals/confidence-sweep";
import { EVAL_RESULTS_FILE, readResults } from "../src/evals/report";

const results = readResults(EVAL_RESULTS_FILE);
if (results === null) throw new Error(`${EVAL_RESULTS_FILE} does not exist yet; run npm run eval:full first`);

console.log(`confidence sweep over the results of ${results.ranAt} (${results.modelId}, ${results.cases.length} eval cases)`);
console.log(`the agent config's threshold is ${agentConfig.confidenceThreshold}`);
for (const line of formatSweep(sweepConfidence(results))) console.log(line);
