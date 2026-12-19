// Reads every seeded order from the dev store named by SEED_ALLOWED_STORE, found by its seed: tag,
// and lists where it differs from the demo store definition. Read-only. Refuses any other store.
// Exits non-zero on any mismatch. Prints order keys and names only.
//   npm run seed:verify
import { setTimeout as sleep } from "node:timers/promises";
import { loadSeedEnv } from "../src/config/seed-env";
import { demoStore } from "../src/evals/orders";
import { customerEmails } from "../src/evals/seed";
import { verifyReport, verifySeed } from "../src/evals/seed-verify";
import { createShopifyClient } from "../src/store/shopify/client";
import { createSeedClient } from "../src/store/shopify/seed";
import { createShopifyStore } from "../src/store/shopify/store";

const env = loadSeedEnv();
const config = {
  storeDomain: env.SHOPIFY_STORE_DOMAIN,
  clientId: env.SHOPIFY_CLIENT_ID,
  clientSecret: env.SHOPIFY_CLIENT_SECRET,
  apiVersion: env.SHOPIFY_API_VERSION,
};
// Built first: it refuses any store but SEED_ALLOWED_STORE before anything is sent.
const client = createSeedClient(config, env.SEED_ALLOWED_STORE);
// Customer emails are compared, so their base is needed.
if (!env.SEED_CUSTOMER_EMAIL_BASE) throw new Error("SEED_CUSTOMER_EMAIL_BASE is not set");

const result = await verifySeed({
  client,
  store: createShopifyStore(createShopifyClient(config)),
  sleep: (ms) => sleep(ms),
  definition: demoStore,
  emails: customerEmails(env.SEED_CUSTOMER_EMAIL_BASE, demoStore.customers),
  timeZone: env.STORE_TIMEZONE,
});
for (const line of verifyReport(result)) console.log(line);
if (result.mismatches.length > 0) process.exitCode = 1;
