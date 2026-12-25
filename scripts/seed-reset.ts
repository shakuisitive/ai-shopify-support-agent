// Deletes every demo store order from the dev store named by SEED_ALLOWED_STORE, found by its seed:
// tag, and touches no other order. Refuses any other store. Stops at the first delete that fails,
// naming the order. Prints order keys and names only.
//   npm run seed:reset
import { loadSeedEnv } from "../src/config/seed-env";
import { demoStore } from "../src/evals/orders";
import { resetSeed } from "../src/evals/seed-reset";
import { createSeedClient } from "../src/store/shopify/seed";

const env = loadSeedEnv();
// Refuses any store but SEED_ALLOWED_STORE before anything is sent.
const client = createSeedClient(
  {
    storeDomain: env.SHOPIFY_STORE_DOMAIN,
    clientId: env.SHOPIFY_CLIENT_ID,
    clientSecret: env.SHOPIFY_CLIENT_SECRET,
    apiVersion: env.SHOPIFY_API_VERSION,
  },
  env.SEED_ALLOWED_STORE,
);
const result = await resetSeed({ client, definition: demoStore, log: (line) => console.log(line) });
console.log(`${result.deleted.length} seeded orders deleted`);
