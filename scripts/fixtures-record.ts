// Re-records the fulfillment fixtures from the seeded orders in the dev store named by
// SEED_ALLOWED_STORE, through the store's own snapshot query. Read-only. Refuses any other store.
// Writes nothing unless every recording is free of the shop domain, the app credentials, the access
// token, the email base and any real address. Prints file names only.
//   npm run fixtures:record
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSeedEnv } from "../src/config/seed-env";
import { recordFixtures, type Recording } from "../src/evals/fixture-record";
import { demoStore } from "../src/evals/orders";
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
if (!env.SEED_CUSTOMER_EMAIL_BASE) throw new Error("SEED_CUSTOMER_EMAIL_BASE is not set");

// Keeps the last GraphQL response as received, and the access token so it can be refused if echoed.
// Token responses are never kept.
let last: Recording | null = null;
// Values no recording may hold. The access token joins once the first request has carried it.
const secrets = [env.SHOPIFY_STORE_DOMAIN, env.SHOPIFY_CLIENT_ID, env.SHOPIFY_CLIENT_SECRET, env.SEED_CUSTOMER_EMAIL_BASE];
const recordingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (String(input).endsWith("/graphql.json")) {
    const token = new Headers(init?.headers).get("X-Shopify-Access-Token");
    if (token && !secrets.includes(token)) secrets.push(token);
    // A failed send is left to the client to retry or report; only a readable answer is kept.
    const body = res.ok ? await res.clone().json().catch(() => null) : null;
    if (body) last = { status: res.status, body };
  }
  return res;
};
const store = createShopifyStore(createShopifyClient(config, recordingFetch));

const files = await recordFixtures({
  client,
  // The store's own reader sends the snapshot query and checks the response parses as a Snapshot.
  readSnapshot: async (orderId) => {
    last = null;
    await store.buildSnapshot(orderId);
    if (!last) throw new Error("no snapshot response was seen");
    return last;
  },
  definition: demoStore,
  secrets,
});

const dir = join(import.meta.dirname, "../src/store/shopify/fixtures");
for (const { file, text } of files) {
  writeFileSync(join(dir, file), text);
  console.log(`recorded ${file}`);
}
