// Prints which eval settings are set (never their values) and the price of the
// configured model. Also the smallest check that repo scripts run under tsx.
import { loadEvalEnv } from "../src/config/eval-env";
import { priceTable } from "../src/config/prices";

const env = loadEvalEnv();
const price = priceTable.models[env.MODEL_ID];

console.log(`model: ${env.MODEL_ID}`);
console.log(`OPENAI_API_KEY: ${env.OPENAI_API_KEY ? "set" : "unset (replay only)"}`);
console.log(`MODEL_SPEND_CAP_USD: ${env.MODEL_SPEND_CAP_USD ?? "unset (no cap)"}`);
console.log(`LMNR_PROJECT_API_KEY: ${env.LMNR_PROJECT_API_KEY ? "set" : "unset (Laminar off)"}`);
console.log(
  price
    ? `price per 1M tokens: input $${price.inputUsdPer1M}, cached input $${price.cachedInputUsdPer1M}, output $${price.outputUsdPer1M} (table ${priceTable.version}, checked ${priceTable.checkedOn})`
    : `no price for ${env.MODEL_ID} in table ${priceTable.version}`,
);
