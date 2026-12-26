// Deletes all Ticket data before a demo take, keeping the Inbox connection and moving its sync point
// to now. Dev only: needs DEV_TOOLS=true and never runs with NODE_ENV=production. Works with either
// adapter. Reads only DATABASE_URL, the dev settings and, for a Gmail Inbox, the Gmail client values
// and token key, which it uses to read Gmail's current point.
//   npm run tickets:reset
// The web image sets NODE_ENV=production, so inside it pass the dev settings for this one command:
//   docker compose exec -e NODE_ENV=development -e DEV_TOOLS=true web npm run tickets:reset
import { loadDevToolsEnv } from "../src/config/dev-tools-env";
import { EnvError } from "../src/config/env";
import { connectDb } from "../src/db/db";
import { runTicketsReset } from "../src/inbox/dev-tools-cli";
import { gmailInbox } from "../src/inbox/gmail-inbox";
import { localInboxAdapter } from "../src/inbox/local-adapter";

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
  process.exitCode = await runTicketsReset({
    args: process.argv.slice(2),
    db,
    now: new Date(),
    settings,
    // A Gmail Inbox's point is a live profile read, so it needs the Gmail client values and token key.
    adapterFor: (kind) =>
      kind === "local"
        ? localInboxAdapter({ db, address: settings.LOCAL_INBOX_ADDRESS })
        : gmailInbox({ db, settings, fetch: globalThis.fetch, now: Date.now }),
    out: process.stdout,
    err: process.stderr,
  });
} finally {
  await close();
}
