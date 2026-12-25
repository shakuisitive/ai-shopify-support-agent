// Creates every demo store order missing from the dev store named by SEED_ALLOWED_STORE, found by
// its seed: tag, then brings each to its defined fulfillments, tracking, refunds and cancel, doing
// only what is still missing, and ends by verifying the store as seed:verify does. Refuses any other
// store. Notifications are off on every call. Prints order keys and names only.
//   npm run seed
import { setTimeout as sleep } from "node:timers/promises";
import { loadSeedEnv } from "../src/config/seed-env";
import { demoStore } from "../src/evals/orders";
import { customerEmails, seed, type SeedDeps } from "../src/evals/seed";
import { verifyReport, verifySeed } from "../src/evals/seed-verify";
import { createShopifyClient } from "../src/store/shopify/client";
import { createSeedClient } from "../src/store/shopify/seed";
import { createShopifyStore } from "../src/store/shopify/store";
import { createShopifyWrites } from "../src/store/shopify/writes";

const env = loadSeedEnv();
const config = {
  storeDomain: env.SHOPIFY_STORE_DOMAIN,
  clientId: env.SHOPIFY_CLIENT_ID,
  clientSecret: env.SHOPIFY_CLIENT_SECRET,
  apiVersion: env.SHOPIFY_API_VERSION,
};
// Built first: it refuses any store but SEED_ALLOWED_STORE before anything is sent.
const client = createSeedClient(config, env.SEED_ALLOWED_STORE);
if (!env.SEED_CUSTOMER_EMAIL_BASE) throw new Error("SEED_CUSTOMER_EMAIL_BASE is not set");

// Built after the guarded seed client, so the store is checked before these exist.
const shopify = createShopifyClient(config);
const deps: SeedDeps = {
  client,
  store: createShopifyStore(shopify),
  writes: createShopifyWrites(shopify),
  clock: Date.now,
  sleep: (ms) => sleep(ms),
  definition: demoStore,
  emails: customerEmails(env.SEED_CUSTOMER_EMAIL_BASE, demoStore.customers),
  timeZone: env.STORE_TIMEZONE,
  log: (line) => console.log(line),
};
const result = await seed(deps);

console.log(
  `${result.created.length} created, ${demoStore.orders.length - result.created.length} already there, ${result.updated.length} brought to their defined state`,
);
if (!result.customNames) {
  console.log("custom names are not found by name lookup; key to Shopify name:");
  for (const [key, name] of Object.entries(result.names)) console.log(`  ${key} ${name}`);
}

// A finished seed is a checked seed. Patient, since search may not have caught up with new orders yet.
const verified = await verifySeed({ ...deps, patient: true });
for (const line of verifyReport(verified)) console.log(line);
if (verified.mismatches.length > 0) process.exitCode = 1;
