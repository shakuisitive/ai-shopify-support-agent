// Fills the Inbox with the committed fake threads, through the same sync as Gmail mail. Dev only:
// needs DEV_TOOLS=true and INBOX_ADAPTER=local, and never runs with NODE_ENV=production. Reads only
// DATABASE_URL and the dev settings. Prints counts and Ticket ids, never an address.
//   npm run tickets:fixtures                          demo addresses, safe for anything public
//   npm run tickets:fixtures -- --match-seeded-orders the seeded orders' addresses, for local agent runs only
// Inside the web image, which sets NODE_ENV=production, pass the dev settings for this one command:
//   docker compose exec -e NODE_ENV=development -e DEV_TOOLS=true -e INBOX_ADAPTER=local web npm run tickets:fixtures
import { supersedeWaitingActions } from "../src/approval/supersede";
import { loadDevToolsEnv } from "../src/config/dev-tools-env";
import { EnvError } from "../src/config/env";
import { connectDb } from "../src/db/db";
import { runTicketsFixtures } from "../src/inbox/dev-tools-cli";

let env;
try {
  env = loadDevToolsEnv();
} catch (error) {
  if (!(error instanceof EnvError)) throw error;
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const { DATABASE_URL, ...settings } = env;
const { db, close } = connectDb(DATABASE_URL);
try {
  process.exitCode = await runTicketsFixtures({
    args: process.argv.slice(2),
    db,
    now: new Date(),
    settings,
    out: process.stdout,
    err: process.stderr,
    onActivity: supersedeWaitingActions,
  });
} finally {
  await close();
}
