import { randomUUIDv7 } from "node:crypto";
import { createServer } from "node:http";
import { createOpenAI } from "@ai-sdk/openai";
import { PgBoss } from "pg-boss";
import { processTicket } from "../approval/process-ticket.js";
import { executeRun } from "../approval/execute-run.js";
import { pollCancel } from "../approval/poll-cancel.js";
import { supersedeWaitingActions } from "../approval/supersede.js";
import { sweep } from "../approval/sweep.js";
import { ticketAgent } from "../approval/ticket-agent.js";
import { spendCapMicros } from "../config/env.js";
import { priceTable } from "../config/prices.js";
import { loadWorkerEnv } from "../config/worker-env.js";
import { connectDb } from "../db/db.js";
import { databaseReachable } from "../db/health.js";
import { gmailInbox } from "../inbox/gmail-inbox.js";
import { localInboxAdapter } from "../inbox/local-adapter.js";
import { syncInbox } from "../inbox/sync.js";
import { startTracing } from "../ledger/tracing.js";
import { errorName } from "../shared/error-name.js";
import { getStorePolicy, policyConfig } from "../store/policy/index.js";
import { createShopifyClient } from "../store/shopify/client.js";
import { createShopifyStore } from "../store/shopify/store.js";
import { createShopifyWrites } from "../store/shopify/writes.js";
import { createApprovalQueues, pgBossApprovalJobs, startApprovalWorkers } from "./approval-queues.js";
import { startInboxPolling } from "./inbox-poll.js";
import { laminarTracingPort } from "./laminar-tracing.js";
import { assertConfiguredModelPriced } from "./model-price-check.js";
import { withoutDetails } from "./without-details.js";

// Refuses to start without the OpenAI key or with an invalid setting, naming it but never its value.
const env = loadWorkerEnv();

// Parse the Store policy now so a missing or invalid file stops the worker at
// startup, before it reports healthy, not on the first Draft.
getStorePolicy();

// Likewise a model with no price would leave every Run's cost unknown, so refuse it before reporting healthy.
assertConfiguredModelPriced(priceTable, env.MODEL_ID);

// Before any model call, so the AI SDK's telemetry reaches Laminar. Off without a key; a Laminar
// failure here or later only leaves the work untraced. Each Run is traced in its Ticket's session,
// with the trace id and link stored on the Run; execution jobs are to be traced the same way when
// they are added.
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
// Named again so `poll` and the executor below see the non-null type.
const connectedInbox = adapter;

const shopify = createShopifyClient({
  storeDomain: env.SHOPIFY_STORE_DOMAIN,
  clientId: env.SHOPIFY_CLIENT_ID,
  clientSecret: env.SHOPIFY_CLIENT_SECRET,
  apiVersion: env.SHOPIFY_API_VERSION,
});
const storeReads = createShopifyStore(shopify);
const storeWrites = createShopifyWrites(shopify);
const agent = ticketAgent({
  store: storeReads,
  model: createOpenAI({ apiKey: env.OPENAI_API_KEY })(env.MODEL_ID),
  timeZone: env.STORE_TIMEZONE,
  now: () => new Date(),
});
const log = (line: string) => console.log(line);

const logError = (line: string) => console.error(line);

function poll(): Promise<void> {
  return withoutDetails("inbox sync", logError, async () => {
    await syncInbox({
      db,
      adapter: connectedInbox,
      now: new Date(),
      bodyMaxChars: env.INBOX_BODY_MAX_CHARS,
      onlyTo: env.INBOX_ONLY_TO,
      log,
      onActivity: supersedeWaitingActions,
    });
  });
}

let boss: PgBoss | null = null;
let stopRequeueChecks: (() => void)[] = [];
let stopping = false;

/**
 * Starts pg-boss, which creates and migrates its own schema (the worker only starts after web has
 * applied ours), the Inbox polling, the `processTicket` queue and the sweep. Until it succeeds the
 * health check fails and it tries again.
 */
async function startBoss(): Promise<void> {
  const candidate = new PgBoss({ connectionString: env.DATABASE_URL, application_name: "worker" });
  candidate.on("error", (error) => console.error(`pg-boss error: ${errorName(error)}`));
  const started: (() => void)[] = [];
  try {
    await candidate.start();
    await createApprovalQueues(candidate);
    const jobs = pgBossApprovalJobs(candidate);
    started.push((await startInboxPolling({ boss: candidate, pollSeconds: env.INBOX_POLL_SECONDS, poll })).stop);
    const workers = await startApprovalWorkers({
      boss: candidate,
      processTicket: async (ticketId) => {
        await processTicket({
          ticketId,
          deps: {
            db,
            agent,
            now: () => new Date(),
            newId: randomUUIDv7,
            prices: priceTable,
            jobs,
            tracing,
            spendCapMicros: spendCapMicros(env),
            retryDelaysSeconds: env.STORE_RETRY_DELAYS_SECONDS,
            log,
          },
        });
      },
      executeRun: async (runId) => {
        await executeRun({
          runId,
          deps: {
            db,
            // The freshness check re-reads the order with the same client the writes use.
            store: { buildSnapshot: (orderId) => storeReads.buildSnapshot(orderId), ...storeWrites },
            inbox: connectedInbox,
            jobs,
            now: () => new Date(),
            timeZone: env.STORE_TIMEZONE,
            policyConfig,
            tracing,
            bodyMaxChars: env.INBOX_BODY_MAX_CHARS,
            replyDeferralHours: env.REPLY_DEFERRAL_HOURS,
            log,
          },
        });
      },
      pollCancel: async (actionId, attempt) => {
        await pollCancel({
          actionId,
          attempt,
          deps: {
            db,
            store: storeWrites,
            inbox: connectedInbox,
            bodyMaxChars: env.INBOX_BODY_MAX_CHARS,
            jobs,
            now: () => new Date(),
            tracing,
            cancelPollMaxSeconds: env.CANCEL_POLL_MAX_SECONDS,
            log,
          },
        });
      },
      sweep: () =>
        sweep({
          db,
          // Reconcile reads the order with the same client the writes use.
          store: storeWrites,
          inbox: connectedInbox,
          jobs,
          now: () => new Date(),
          tracing,
          bodyMaxChars: env.INBOX_BODY_MAX_CHARS,
          replyDeferralHours: env.REPLY_DEFERRAL_HOURS,
          executionTimeoutSeconds: env.EXECUTION_TIMEOUT_SECONDS,
          log,
        }),
      sweepSeconds: env.SWEEP_SECONDS,
      log,
    });
    started.push(workers.stop);
    boss = candidate;
    stopRequeueChecks = started;
    console.log(`worker polling the Inbox every ${env.INBOX_POLL_SECONDS}s, sweeping every ${env.SWEEP_SECONDS}s`);
  } catch (error) {
    console.error(`pg-boss failed to start: ${errorName(error)}`);
    for (const stop of started) stop();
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
  for (const stop of stopRequeueChecks) stop();
  // Gives a running poll or Run up to 20s. Either way its transaction commits or rolls back whole; a
  // Run cut off here commits nothing, so its Messages stay unprocessed for the sweep to send again.
  await boss?.stop({ graceful: true, timeout: 20_000 }).catch(() => undefined);
  await closeDb().catch(() => undefined);
  // Sends the last spans; bounded because Laminar's own export timeout is 30s.
  await Promise.race([tracing.stop(), new Promise((resolve) => setTimeout(resolve, TRACING_FLUSH_TIMEOUT_MS).unref())]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
