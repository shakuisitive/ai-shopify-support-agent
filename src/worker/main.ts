import { createServer } from "node:http";
import { PgBoss } from "pg-boss";
import { loadEnv } from "../config/env.js";
import { priceTable } from "../config/prices.js";
import { connectDb } from "../db/db.js";
import { databaseReachable } from "../db/health.js";
import { gmailInbox } from "../inbox/gmail-inbox.js";
import { localInboxAdapter } from "../inbox/local-adapter.js";
import { syncInbox } from "../inbox/sync.js";
import { startTracing } from "../ledger/tracing.js";
import { getStorePolicy } from "../store/policy/index.js";
import { startInboxPolling } from "./inbox-poll.js";
import { laminarTracingPort } from "./laminar-tracing.js";
import { assertConfiguredModelPriced } from "./model-price-check.js";

const env = loadEnv();

// Parse the Store policy now so a missing or invalid file stops the worker at
// startup, before it reports healthy, not on the first Draft.
getStorePolicy();

// Likewise a model with no price would leave every Run's cost unknown, so refuse it before reporting healthy.
assertConfiguredModelPriced(priceTable, env.MODEL_ID);

// Before any model call, so the AI SDK's telemetry reaches Laminar. Off without a key; a Laminar
// failure here or later only leaves the work untraced. Nothing in the worker calls the model yet;
// Runs and execution jobs are to be wrapped in `tracing.withTrace` when they are added.
const tracing = await startTracing(env, laminarTracingPort);

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
const RESTART_DELAY_MS = 10_000;
const HEALTH_TIMEOUT_MS = 2_000;
const TRACING_FLUSH_TIMEOUT_MS = 5_000;

const { db, close: closeDb } = connectDb(env.DATABASE_URL);
const adapter =
  env.INBOX_ADAPTER === "gmail"
    ? gmailInbox({ db, settings: env, fetch: globalThis.fetch, now: Date.now })
    : localInboxAdapter({ db, address: env.LOCAL_INBOX_ADDRESS });
// The env loader requires every Gmail setting for the Gmail adapter, so this can't happen.
if (!adapter) throw new Error("the Gmail adapter needs its settings");
// Named again so `poll` below sees the non-null type.
const inboxReader = adapter;

/** Names only the error's class: a database error's message can quote query values such as addresses. */
function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (typeof error === "object" && error !== null) return error.constructor?.name ?? "object";
  return typeof error;
}

async function poll(): Promise<void> {
  try {
    await syncInbox({
      db,
      adapter: inboxReader,
      now: new Date(),
      bodyMaxChars: env.INBOX_BODY_MAX_CHARS,
      log: (line) => console.log(line),
    });
  } catch (error) {
    console.error(`inbox sync: failed (${errorName(error)})`);
    // pg-boss stores a failed job's error, so this one carries nothing from the original.
    // eslint-disable-next-line preserve-caught-error -- the original's message may quote addresses
    throw new Error("inbox sync failed");
  }
}

let boss: PgBoss | null = null;
let stopRequeueCheck: (() => void) | null = null;
let stopping = false;

/**
 * Starts pg-boss, which creates and migrates its own schema (the worker only starts after web has
 * applied ours), and the Inbox polling. Until it succeeds the health check fails and it tries again.
 */
async function startBoss(): Promise<void> {
  const candidate = new PgBoss({ connectionString: env.DATABASE_URL, application_name: "worker" });
  candidate.on("error", (error) => console.error(`pg-boss error: ${errorName(error)}`));
  try {
    await candidate.start();
    ({ stop: stopRequeueCheck } = await startInboxPolling({ boss: candidate, pollSeconds: env.INBOX_POLL_SECONDS, poll }));
    boss = candidate;
    console.log(`worker polling the Inbox every ${env.INBOX_POLL_SECONDS}s`);
  } catch (error) {
    console.error(`pg-boss failed to start: ${errorName(error)}`);
    await candidate.stop({ graceful: false }).catch(() => undefined);
    if (!stopping) setTimeout(() => void startBoss(), RESTART_DELAY_MS);
  }
}

/** pg-boss is started and its schema answers through its own connections. */
async function bossReachable(): Promise<boolean> {
  if (!boss) return false;
  const timeout = new Promise<false>((resolve) => setTimeout(() => resolve(false), HEALTH_TIMEOUT_MS).unref());
  return Promise.race([boss.isInstalled().catch(() => false), timeout]);
}

const server = createServer((req, res) => {
  if (req.url !== "/health") {
    res.writeHead(404).end();
    return;
  }
  Promise.all([databaseReachable(env.DATABASE_URL), bossReachable()]).then(([database, jobs]) => {
    const ok = database && jobs;
    res
      .writeHead(ok ? 200 : 503, { "content-type": "application/json" })
      .end(JSON.stringify({ ok, database, jobs }));
  });
});

server.listen(port, () => console.log(`worker health on :${port}`));
void startBoss();

async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  stopRequeueCheck?.();
  // Lets a running poll finish; its transaction commits or rolls back as a whole either way.
  await boss?.stop({ graceful: true, timeout: 20_000 }).catch(() => undefined);
  await closeDb().catch(() => undefined);
  // Sends the last spans; bounded because Laminar's own export timeout is 30s.
  await Promise.race([tracing.stop(), new Promise((resolve) => setTimeout(resolve, TRACING_FLUSH_TIMEOUT_MS).unref())]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
