// Creates every demo store order missing from the dev store named by SEED_ALLOWED_STORE, found by
// its seed: tag, then brings each to its defined fulfillments, tracking, refunds and cancel, doing
// only what is still missing. Refuses any other store. Notifications are off on every call. Prints order keys
// and names only.
//   npm run seed
import { setTimeout as sleep } from "node:timers/promises";
import { loadSeedEnv } from "../src/config/seed-env";
import { demoStore } from "../src/evals/orders";
import { customerEmails, seed } from "../src/evals/seed";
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
const result = await seed({
  client,
  store: createShopifyStore(shopify),
  writes: createShopifyWrites(shopify),
  clock: Date.now,
  sleep: (ms) => sleep(ms),
  definition: demoStore,
  emails: customerEmails(env.SEED_CUSTOMER_EMAIL_BASE, demoStore.customers),
  timeZone: env.STORE_TIMEZONE,
  log: (line) => console.log(line),
});

console.log(
  `${result.created.length} created, ${demoStore.orders.length - result.created.length} already there, ${result.updated.length} brought to their defined state`,
);
if (!result.customNames) {
  console.log("custom names are not found by name lookup; key to Shopify name:");
  for (const [key, name] of Object.entries(result.names)) console.log(`  ${key} ${name}`);
}
