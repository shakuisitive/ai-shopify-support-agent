import type { DevToolsEnv } from "../config/dev-tools-env";
import type { Db } from "../db/db";
import { inbox, type InboxAdapterKind } from "../db/schema";
import { InboxAdapterError, type InboxFailureKind, type InboxReader } from "./adapter";
import { devToolsRefusal, type DevToolsRefusal } from "./dev-tools";
import { loadFixtures, type LoadFixturesError } from "./fixtures-loader";
import type { OnActivity } from "./ingest";
import { resetTicketData } from "./reset";

type Output = { write(chunk: string): unknown };

export type DevToolsCliSettings = Omit<DevToolsEnv, "DATABASE_URL">;

const MATCH_SEEDED_ORDERS = "--match-seeded-orders";
const FIXTURES_USAGE = `usage: npm run tickets:fixtures -- [${MATCH_SEEDED_ORDERS}]`;
const RESET_USAGE = "usage: npm run tickets:reset";

const RESET_READ_FAILURES: Record<InboxFailureKind, string> = {
  disconnected: "Gmail refused the stored connection, so nothing was deleted. Reconnect Gmail on the Inbox settings page first.",
  transient: "Gmail couldn't be reached or is busy, so nothing was deleted. Try again in a moment.",
  unexpected: "Gmail gave an answer reset couldn't read, so nothing was deleted.",
};

const REFUSALS: Record<DevToolsRefusal, string> = {
  dev_tools_off: "Dev tools are off. Set DEV_TOOLS=true (never in production) to use them.",
  production: "Dev tools never run with NODE_ENV=production.",
  not_local_adapter: "Fixtures need INBOX_ADAPTER=local, so fake mail never mixes with a real Gmail Inbox.",
};

const FIXTURE_ERRORS: Record<LoadFixturesError, string> = {
  ...REFUSALS,
  seed_base_invalid: `${MATCH_SEEDED_ORDERS} needs SEED_CUSTOMER_EMAIL_BASE set to a Gmail local part with no + tag.`,
  inbox_not_local: "A Gmail Inbox is connected, so fixtures can't load. Run tickets:reset, and use the local adapter on a fresh database.",
};

/**
 * `npm run tickets:fixtures`: fills the Inbox with the committed fake threads, through the same
 * sync as Gmail mail. Demo addresses unless `--match-seeded-orders` is passed. Prints only counts
 * and Ticket ids, never an address. Returns the process exit code; failures print one line to `err`.
 */
export async function runTicketsFixtures(deps: {
  args: readonly string[];
  db: Db;
  now: Date;
  settings: DevToolsCliSettings;
  out: Output;
  err: Output;
  /** Passed to the sync: runs for each fixture Message that is new activity on a Ticket. */
  onActivity: OnActivity;
}): Promise<number> {
  const { args, out, err } = deps;
  if (args.length > 1 || (args.length === 1 && args[0] !== MATCH_SEEDED_ORDERS)) {
    err.write(`${FIXTURES_USAGE}\n`);
    return 1;
  }
  const result = await loadFixtures({
    db: deps.db,
    settings: deps.settings,
    now: deps.now,
    addresses: args[0] === MATCH_SEEDED_ORDERS ? "seeded-orders" : "demo",
    log: (line) => out.write(`${line}\n`),
    onActivity: deps.onActivity,
  });
  if (!result.ok) {
    err.write(`${FIXTURE_ERRORS[result.error]}\n`);
    return 1;
  }
  out.write(
    [
      `Loaded ${result.threads} threads (${result.messages} Messages) into ${result.ticketIds.length} Tickets:`,
      ...result.ticketIds,
    ].join("\n") + "\n",
  );
  return 0;
}

/**
 * `npm run tickets:reset`: deletes all Ticket data before a demo take, keeping the Inbox connection
 * and moving its sync point to now. Works with either adapter. The point is read through the
 * recorded Inbox's adapter (for Gmail, a live profile read); `adapterFor` returns null when that
 * adapter can't be built, and nothing is deleted, as when the read fails. With no Inbox recorded no
 * adapter is needed. Returns the process exit code.
 */
export async function runTicketsReset(deps: {
  args: readonly string[];
  db: Db;
  now: Date;
  settings: DevToolsCliSettings;
  adapterFor: (kind: InboxAdapterKind) => Pick<InboxReader, "currentHistoryPoint"> | null;
  out: Output;
  err: Output;
}): Promise<number> {
  const { db, settings, out, err } = deps;
  if (deps.args.length > 0) {
    err.write(`${RESET_USAGE}\n`);
    return 1;
  }
  const refusal = devToolsRefusal(settings, { needsLocalAdapter: false });
  if (refusal) {
    err.write(`${REFUSALS[refusal]}\n`);
    return 1;
  }
  const [recorded] = await db.select({ adapter: inbox.adapter }).from(inbox);
  const adapter = recorded ? deps.adapterFor(recorded.adapter) : null;
  if (recorded && !adapter) {
    const needs = recorded.adapter === "gmail" ? " A Gmail Inbox needs GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and INBOX_TOKEN_KEY." : "";
    err.write(`Can't read the ${recorded.adapter} Inbox's current sync point, so nothing was deleted.${needs}\n`);
    return 1;
  }
  let deleted;
  try {
    deleted = await resetTicketData({ db, adapter, now: deps.now });
  } catch (error) {
    if (!(error instanceof InboxAdapterError)) throw error;
    err.write(`${RESET_READ_FAILURES[error.kind]}\n`);
    return 1;
  }
  out.write(
    `Deleted ${deleted.tickets} Tickets and ${deleted.messages} Messages. ` +
      `${recorded ? "The Inbox connection was kept and its sync point moved to now." : "No Inbox is connected."}\n`,
  );
  return 0;
}
