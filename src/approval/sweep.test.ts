import { randomUUIDv7 } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { priceTable } from "../config/prices";
import { inbox, messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { markMessagesProcessed, unprocessedInboundMessageIds } from "../inbox/hand-off";
import { ingestMessage } from "../inbox/ingest";
import { markInboxDisconnected } from "../inbox/inbox-connection";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { transitionTicketStatus } from "../inbox/status";
import { parsedMessage } from "../inbox/testing/parsed-message";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { untraced, type Tracing } from "../ledger/tracing";
import { buildCancelOrder, buildSendReply } from "../store/actions";
import { createFakeStore, type FakeStoreOptions } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import type { RefundOrderPayload } from "../store/writes";
import { moveAction } from "./actions";
import { decideRun } from "./decide-run";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import type { ApprovalJobs } from "./jobs";
import { processTicket } from "./process-ticket";
import { RECONCILE_REPEAT_SECONDS, sweep, type SweepDeps } from "./sweep";
import { supersedeWaitingActions } from "./supersede";
import { actionsOf, anOperator, cannedResult, customerWrites as cannedCustomerWrites, REFUND_REPLY, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";
import { ticketWithRun } from "./testing/ticket-with-run";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const INBOX = "support@demo-store.test";
const TRACE = { traceId: "0193f1c2-7a4b-7c3d-9e8f-0a1b2c3d4e5f", traceUrl: "https://laminar.test/traces/1" };
const TIMEOUT = 300;
const CLAIMED = 60;
/** The first instant the sweep counts an Action claimed at `CLAIMED` as stuck. */
const STUCK = CLAIMED + TIMEOUT + 1;
const CANCEL_REPLY = "Hi Grace, order #5092 is cancelled and your money is on its way back.";
const CANCEL_ORDER = "gid://shopify/Order/5092";

/** Order #5092 (an id the shared orders leave free), unfulfilled, so the fake store can cancel it. */
const mugOrder: EmailedOrder = {
  id: CANCEL_ORDER,
  name: "#5092",
  email: "grace@demo-store.test",
  customerFirstName: "Grace",
  processedDaysAgo: 5,
  currency: "USD",
  lineItems: [{ id: "gid://shopify/LineItem/1", title: "Ceramic Mug", quantity: 2, fulfilledQuantity: 0 }],
  total: "48.0",
  totalRefunded: "0.0",
  fulfillmentStatus: "UNFULFILLED",
  fulfillments: [],
};

let messageCount = 0;

/** A customer email on `thread` at `when`; returns its Ticket id. */
async function customerWrites(thread: string, when: Date): Promise<string> {
  messageCount += 1;
  const ingested = await ingestMessage({
    db: db(),
    inbox: { address: INBOX },
    bodyMaxChars: 8000,
    onActivity: supersedeWaitingActions,
    now: when,
    message: parsedMessage({
      gmailMessageId: `sweep-msg-${messageCount}`,
      gmailThreadId: thread,
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: when,
      subject: "Where is my order?",
      text: "Has order #5002 shipped?",
    }),
  });
  if (ingested.kind !== "ingested") throw new Error(`expected a stored Message, got ${ingested.kind}`);
  return ingested.ticketId;
}

/**
 * The fake store, the connected local Inbox, a recording job port and a tracer around one clock, set
 * per pass; `deps` is a sweep pass's, `execute` an executeRun job's. Counts every refund sent.
 */
async function world(storeOptions: Pick<FakeStoreOptions, "unreachable"> = {}) {
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => clock });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder], ...storeOptions });
  const recorded = recordingJobs();
  const refunds: RefundOrderPayload[] = [];
  const logged: string[] = [];
  const tracing: Pick<Tracing, "withTrace"> = { withTrace: async (_span, work) => ({ value: await work(TRACE), trace: TRACE }) };
  let clock = at(CLAIMED);
  const countedStore = {
    ...store,
    createRefund: async (payload: RefundOrderPayload) => (refunds.push(payload), store.createRefund(payload)),
  };
  const deps: SweepDeps = {
    db: db(),
    store: countedStore,
    inbox: adapter,
    jobs: recorded.jobs,
    now: () => clock,
    tracing,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    executionTimeoutSeconds: TIMEOUT,
    log: (line) => logged.push(line),
  };
  const execute: ExecuteRunDeps = {
    db: db(),
    store: { ...countedStore, buildSnapshot: async (orderId) => snapshotOf({ orderId, name: `#${orderId.split("/").pop()}` }) },
    inbox: adapter,
    jobs: recorded.jobs,
    now: () => clock,
    timeZone: "America/New_York",
    policyConfig,
    tracing,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: (line) => logged.push(line),
  };
  const pass = (seconds: number) => {
    clock = at(seconds);
    return sweep(deps);
  };
  const setClock = (seconds: number) => {
    clock = at(seconds);
  };
  return { store, adapter, deps, execute, pass, setClock, sent: recorded.sent, refunds, logged };
}

let threads = 0;

/** Grace writes on a new thread, a Run plans `build` and an Operator approves it at 30 s. */
async function approvedRun(build: (ticketId: string) => ReturnType<typeof cannedResult>) {
  threads += 1;
  const ticketId = await cannedCustomerWrites(db(), `sweep-run-${threads}`, at(0));
  const runId = await runWith(db(), ticketId, build, at(10));
  const operator = await anOperator(db());
  const decided = await decideRun({ db: db(), runId, operatorId: operator.operatorId, decision: { kind: "approve" }, now: at(30), jobs: recordingJobs().jobs });
  if (!decided.ok) throw new Error(`decision refused: ${decided.why}`);
  const [change, reply] = await actionsOf(db(), runId);
  return { ticketId, runId, change: change!, reply: reply! };
}

/** An Approval Run that cancels order #5092 with a refund and tells Grace. */
const cancelResult = (ticketId: string) =>
  cannedResult({
    intents: ["cancel_order"],
    route: "approval",
    reasonCodes: ["mutating_action"],
    snapshot: snapshotOf({ orderId: CANCEL_ORDER, name: "#5092" }),
    actions: [
      buildCancelOrder({ actionId: randomUUIDv7(), ticketId, orderId: CANCEL_ORDER, refund: true }),
      buildSendReply({ actionId: randomUUIDv7(), ticketId, text: CANCEL_REPLY }),
    ],
  });

const EXECUTOR = { by: "executor" } as const;

/** The executor claims the Action at `CLAIMED` and is cut off before it settles it. */
async function claimedAndCutOff(actionId: string) {
  const claimed = await moveAction({ db: db(), actionId, from: "approved", to: "executing", actor: EXECUTOR, now: at(CLAIMED) });
  if (!claimed.moved) throw new Error(`couldn't claim: ${claimed.why}`);
}

async function ticketOf(ticketId: string) {
  const [row] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
  return row!;
}

const outboundOf = (ticketId: string) =>
  db()
    .select({ text: messages.newContent, actionId: messages.actionId })
    .from(messages)
    .where(eq(messages.ticketId, ticketId))
    .then((rows) => rows.filter((m) => m.actionId !== null));

const executeRunsSent = (sent: ReturnType<typeof recordingJobs>["sent"]) =>
  sent.flatMap((job) => (job.name === "executeRun" ? [job.runId] : []));

describe("sweep: Tickets waiting for a Run", () => {
  it("sends processTicket for every Ticket with unprocessed customer Messages, oldest waiting first", async () => {
    const later = await customerWrites("thread-later", at(20));
    const earlier = await customerWrites("thread-earlier", at(10));
    const w = await world();

    await w.pass(30);

    expect(w.sent).toEqual([
      { name: "processTicket", ticketId: earlier, startAfter: null },
      { name: "processTicket", ticketId: later, startAfter: null },
    ]);
  });

  it("leaves a Ticket whose customer Messages have all been handled", async () => {
    const { ticketId, runId } = await ticketWithRun(db());
    const handled = await unprocessedInboundMessageIds({ db: db(), ticketId });
    await markMessagesProcessed({ db: db(), messageIds: handled, runId, now: at(5) });
    const w = await world();

    await w.pass(30);

    expect(w.sent).toEqual([]);
  });

  it("picks up a Ticket again on every pass while its Messages wait, as when its job was lost", async () => {
    const ticketId = await customerWrites("thread-lost", at(0));
    const w = await world();

    await w.pass(10);
    await w.pass(15);

    expect(w.sent.map((job) => job.name === "processTicket" && job.ticketId)).toEqual([ticketId, ticketId]);
  });

  it("gives a Ticket whose processTicket send was dropped its Run on the next pass", async () => {
    // Ingestion stored the Message, then the send to the job queue was lost: nothing is queued.
    const ticketId = await customerWrites("thread-stranded", at(0));
    const w = await world();

    await w.pass(10);
    const [job] = w.sent;
    if (job?.name !== "processTicket") throw new Error("expected processTicket");
    const outcome = await processTicket({
      ticketId: job.ticketId,
      deps: {
        db: db(),
        agent: async () => cannedResult(),
        now: () => at(11),
        newId: () => randomUUIDv7(),
        prices: priceTable,
        jobs: recordingJobs().jobs,
        tracing: untraced,
        spendCapMicros: null,
        retryDelaysSeconds: [60, 300],
        log: () => {},
      },
    });

    expect(outcome.kind).toBe("ran");
    expect(await unprocessedInboundMessageIds({ db: db(), ticketId })).toEqual([]);
    expect((await ticketOf(ticketId)).status).not.toBe("new");
  });

  it("sends processTicket for a Ticket owed a fresh Run after its plan went stale", async () => {
    const { ticketId, runId, change, reply } = await approvedRun(refundResult);
    // The executor found the order changed: the plan went stale and the Ticket is back to processing,
    // then the processTicket send was lost.
    for (const action of [change, reply]) {
      await moveAction({ db: db(), actionId: action.id, from: "approved", to: "stale", actor: EXECUTOR, now: at(40), changes: { changedFields: ["financialStatus"] } });
    }
    await transitionTicketStatus({ db: db(), ticketId, from: "executing", to: "processing", actor: EXECUTOR, now: at(40) });
    const w = await world();

    await w.pass(45);

    expect(w.sent).toEqual([{ name: "processTicket", ticketId, startAfter: null }]);
    expect(executeRunsSent(w.sent)).not.toContain(runId);
  });

  it("still sends the other Tickets' jobs when one send fails, and logs only counts", async () => {
    const first = await customerWrites("thread-send-fails", at(10));
    const second = await customerWrites("thread-send-works", at(20));
    const sentFor: string[] = [];
    const jobs: ApprovalJobs = {
      executeRun: async () => undefined,
      pollCancel: async () => undefined,
      processTicket: async ({ ticketId }) => {
        if (ticketId === first) throw new Error("queue down for grace@demo-store.test");
        sentFor.push(ticketId);
      },
    };
    const w = await world();

    await sweep({ ...w.deps, jobs });

    expect(sentFor).toEqual([second]);
    expect(w.logged.join("\n")).not.toContain("demo-store.test");
    expect(w.logged).toContain("sweep: couldn't send processTicket for 1 of 2 Tickets (Error), next pass retries");
  });
});

describe("sweep: approved Runs", () => {
  it("sends executeRun for an approved Run on the first pass after the approval, and on every pass until it is claimed", async () => {
    const { runId } = await approvedRun(refundResult);
    const w = await world();

    await w.pass(31);
    await w.pass(36);

    expect(executeRunsSent(w.sent)).toEqual([runId, runId]);
  });

  it("makes one refund however many of the sent executeRun jobs run, and sends the reply once", async () => {
    const { ticketId } = await approvedRun(refundResult);
    const w = await world();

    await w.pass(31);
    await w.pass(36);
    for (const sentRunId of executeRunsSent(w.sent)) await executeRun({ runId: sentRunId, deps: w.execute });

    expect(w.refunds).toHaveLength(1);
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([REFUND_REPLY]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("leaves a Run while one of its Actions is executing", async () => {
    const { change } = await approvedRun(refundResult);
    await claimedAndCutOff(change.id);
    const w = await world();

    await w.pass(CLAIMED + 5);

    expect(executeRunsSent(w.sent)).toEqual([]);
  });

  it("sends the reply after the change succeeded and the job was cut off before the reply, and nothing goes stale", async () => {
    const { ticketId, runId } = await approvedRun(refundResult);
    const w = await world();
    // The first job makes the refund, then a transient failure stops it before the reply's claim
    // and the job isn't run again.
    let thrown = false;
    const flaky: ExecuteRunDeps = {
      ...w.execute,
      db: new Proxy(w.execute.db, {
        get(target, key, receiver) {
          if (key === "select" && w.refunds.length === 1 && !thrown) {
            thrown = true;
            throw new Error("connection reset");
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      }),
    };
    await expect(executeRun({ runId, deps: flaky })).rejects.toThrow("connection reset");
    // The refund is now in the order, so the Run's Snapshot no longer matches it.
    const freshness: string[] = [];
    const watching: ExecuteRunDeps = { ...w.execute, store: { ...w.execute.store, buildSnapshot: async (id) => (freshness.push(id), snapshotOf()) } };

    await w.pass(CLAIMED + 5);
    for (const sentRunId of executeRunsSent(w.sent)) await executeRun({ runId: sentRunId, deps: watching });

    expect(w.refunds).toHaveLength(1);
    expect(freshness).toEqual([]);
    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["succeeded", "succeeded"]);
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([REFUND_REPLY]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("sends executeRun for the reply of a cancel that succeeded when the cancel poll's send was lost", async () => {
    const { ticketId, runId, change } = await approvedRun(cancelResult);
    const w = await world();
    await claimedAndCutOff(change.id);
    await moveAction({ db: db(), actionId: change.id, from: "executing", to: "succeeded", actor: EXECUTOR, now: at(CLAIMED + 6) });

    await w.pass(CLAIMED + 10);
    for (const sentRunId of executeRunsSent(w.sent)) await executeRun({ runId: sentRunId, deps: w.execute });

    expect(executeRunsSent(w.sent)).toEqual([runId]);
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([CANCEL_REPLY]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });
});

describe("sweep: a reply deferred while the Inbox is disconnected", () => {
  const HOUR = 3600;
  const LIMIT = 24 * HOUR;

  /** An approved refund whose job ran at 31 s with the Inbox disconnected: the refund went, the reply waits. */
  async function deferred() {
    const run = await approvedRun(refundResult);
    const thread = `sweep-run-${threads}`;
    const w = await world();
    await markInboxDisconnected(db(), at(30));
    await w.pass(31);
    expect(await executeRun({ runId: run.runId, deps: w.execute })).toEqual({ kind: "deferred" });
    w.sent.length = 0;
    return { ...run, thread, w };
  }

  const reconnect = () => db().update(inbox).set({ state: "connected", disconnectedAt: null });

  it("doesn't send the Run again while the Inbox stays disconnected, and never counts the waiting reply as stuck", async () => {
    const { ticketId, runId, reply, w } = await deferred();

    for (const seconds of [36, 41, STUCK, HOUR, LIMIT - 1]) await w.pass(seconds);

    expect(executeRunsSent(w.sent)).toEqual([]);
    expect((await actionsOf(db(), runId))[1]).toMatchObject({ id: reply.id, state: "approved", deferredSince: at(31) });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "executing" });
    const trail = await auditTrailForTicket({ db: db(), ticketId });
    expect(trail.filter((e) => e.actionId === reply.id && e.actor === "sweep")).toEqual([]);
  });

  it("sends the Run on the first pass after the Inbox reconnects, and the reply goes", async () => {
    const { ticketId, runId, w } = await deferred();
    await w.pass(HOUR);
    await reconnect();

    await w.pass(HOUR + 5);
    expect(executeRunsSent(w.sent)).toEqual([runId]);
    await executeRun({ runId, deps: w.execute });

    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([REFUND_REPLY]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("sends the Run once the reply has waited the set hours, so it fails and the Ticket goes to the Operator", async () => {
    const { ticketId, runId, reply, w } = await deferred();

    await w.pass(31 + LIMIT);
    expect(executeRunsSent(w.sent)).toEqual([runId]);
    await executeRun({ runId, deps: w.execute });

    expect((await actionsOf(db(), runId))[1]).toMatchObject({ id: reply.id, state: "failed", failureReasonCode: "inbox_disconnected" });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("sends the Run when the customer wrote again, so the waiting reply is withdrawn unsent", async () => {
    const { ticketId, runId, reply, thread, w } = await deferred();
    await cannedCustomerWrites(db(), thread, at(HOUR));

    await w.pass(HOUR + 5);
    expect(executeRunsSent(w.sent)).toEqual([runId]);
    await executeRun({ runId, deps: w.execute });

    expect((await actionsOf(db(), runId))[1]).toMatchObject({ id: reply.id, state: "superseded", withdrawnBecause: "new_message" });
    expect(await outboundOf(ticketId)).toEqual([]);
  });
});

describe("sweep: Actions stuck executing", () => {
  it("leaves an executing Action until the timeout has passed since its claim", async () => {
    const { runId, change } = await approvedRun(refundResult);
    await claimedAndCutOff(change.id);
    const w = await world();

    await w.pass(CLAIMED + TIMEOUT);

    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["executing", "approved"]);
    expect(w.refunds).toEqual([]);
  });

  it("turns a refund cut off mid-call unknown, reconciles it by resending with the same key, and sends executeRun for the reply once confirmed", async () => {
    const { ticketId, runId, change } = await approvedRun(refundResult);
    await claimedAndCutOff(change.id);
    const w = await world();

    await w.pass(STUCK);

    const [refund, reply] = await actionsOf(db(), runId);
    expect(refund).toMatchObject({ state: "succeeded", reconcileResult: { outcome: "confirmed" } });
    expect(w.refunds.map((p) => JSON.stringify(p))).toEqual([change.payload]);
    expect(reply!.state).toBe("approved");
    expect(executeRunsSent(w.sent)).toEqual([runId]);

    await executeRun({ runId, deps: w.execute });
    expect(w.refunds).toHaveLength(1);
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([REFUND_REPLY]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });

    const trail = await auditTrailForTicket({ db: db(), ticketId });
    expect(trail.filter((e) => e.actor === "sweep").map((e) => `${e.kind}:${e.fromState}->${e.toState}`)).toEqual(["action_state:executing->unknown"]);
  });

  it("hands the Ticket to the Operator when reconcile can't read, withdrawing the reply, all as the sweep", async () => {
    const { ticketId, runId, change } = await approvedRun(refundResult);
    await claimedAndCutOff(change.id);
    const w = await world({ unreachable: { createRefund: true } });

    await w.pass(STUCK);

    const [refund, reply] = await actionsOf(db(), runId);
    expect(refund).toMatchObject({ state: "unknown", reconcileResult: { outcome: "couldnt_check", checkedAt: at(STUCK).toISOString() } });
    expect(refund!.failureText).toMatch(/300 seconds/);
    expect(reply).toMatchObject({ state: "superseded", withdrawnBecause: "change_did_not_succeed" });
    expect(executeRunsSent(w.sent)).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });

    const bySweep = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actor === "sweep");
    expect(bySweep.map((e) => `${e.kind}:${e.fromState}->${e.toState}`).sort()).toEqual(
      ["action_state:executing->unknown", "action_state:approved->superseded", "ticket_status:executing->needs_operator"].sort(),
    );
    expect(bySweep.every((e) => e.traceId === TRACE.traceId)).toBe(true);
  });

  it("still hands the Ticket over when the pass fails between the move to unknown and the end of its check", async () => {
    const { ticketId, runId, change } = await approvedRun(refundResult);
    await claimedAndCutOff(change.id);
    const w = await world({ unreachable: { createRefund: true } });
    // Keeping the check's result fails: the Action is unknown, but nothing after the move happened.
    const failing: SweepDeps = {
      ...w.deps,
      db: new Proxy(w.deps.db, {
        get(target, key, receiver) {
          if (key === "update") throw new Error("connection reset");
          return Reflect.get(target, key, receiver) as unknown;
        },
      }),
    };
    w.setClock(STUCK);
    await sweep(failing);

    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["unknown", "approved"]);
    expect(w.logged).toContain("sweep: couldn't settle 1 of 1 stuck Actions (Error), next pass retries");
    // The same pass sent executeRun for the waiting reply; that job finds the unknown change and hands over.
    expect(executeRunsSent(w.sent)).toEqual([runId]);
    await executeRun({ runId, deps: w.execute });
    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["unknown", "superseded"]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("turns a cancel cut off before its job id was kept unknown, and confirms it when the order reads cancelled", async () => {
    const { ticketId, runId, change } = await approvedRun(cancelResult);
    await claimedAndCutOff(change.id);
    const w = await world();
    // Shopify took the cancel and finished it, but the job id never reached the Action.
    const jobId = await w.store.startCancel(JSON.parse(change.payload));
    await w.store.pollJob(jobId);
    await w.store.pollJob(jobId);

    await w.pass(STUCK);

    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["succeeded", "approved"]);
    expect(executeRunsSent(w.sent)).toEqual([runId]);
    await executeRun({ runId, deps: w.execute });
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([CANCEL_REPLY]);
  });

  it("turns a cancel whose poll send was lost unknown, and hands the Ticket over when the order isn't cancelled", async () => {
    const { ticketId, runId, change } = await approvedRun(cancelResult);
    const w = await world();
    w.setClock(CLAIMED);
    expect(await executeRun({ runId, deps: w.execute })).toEqual({ kind: "cancel_started" });
    // The poll job recorded above was lost: nothing looks at the cancel's job again.
    w.sent.length = 0;

    await w.pass(STUCK);

    const [cancel, reply] = await actionsOf(db(), runId);
    expect(cancel).toMatchObject({ id: change.id, state: "unknown", reconcileResult: { outcome: "not_confirmed" } });
    expect(reply!.state).toBe("superseded");
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("confirms a reply cut off after Gmail sent it, stores it as sent and answers the Ticket", async () => {
    const { ticketId, runId } = await approvedRun(() => cannedResult({ route: "approval", reasonCodes: ["low_confidence"] }));
    const w = await world();
    w.setClock(CLAIMED);
    // Gmail sends the reply, then the job stops before hearing back.
    let gmailSent!: () => void;
    const delivered = new Promise<void>((resolve) => (gmailSent = resolve));
    void executeRun({
      runId,
      deps: {
        ...w.execute,
        inbox: {
          ...w.execute.inbox,
          send: async (input) => {
            await w.adapter.send(input);
            gmailSent();
            return new Promise(() => {});
          },
        },
      },
    });
    await delivered;

    await w.pass(STUCK);

    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["succeeded"]);
    expect(await outboundOf(ticketId)).toHaveLength(1);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });
});

describe("sweep: unknown Actions whose check couldn't read", () => {
  /** A refund the sweep turned unknown at `STUCK` while the store was down. */
  async function unreadRefund() {
    const { ticketId, runId, change } = await approvedRun(refundResult);
    await claimedAndCutOff(change.id);
    const down = await world({ unreachable: { createRefund: true } });
    await down.pass(STUCK);
    return { ticketId, runId, change };
  }

  it("checks again once the spacing has passed since the last check, not on every pass", async () => {
    const { runId } = await unreadRefund();
    const w = await world({ unreachable: { createRefund: true } });

    await w.pass(STUCK + 5);
    await w.pass(STUCK + RECONCILE_REPEAT_SECONDS - 1);
    expect(w.refunds).toEqual([]);

    await w.pass(STUCK + RECONCILE_REPEAT_SECONDS);
    expect(w.refunds).toHaveLength(1);
    const [refund] = await actionsOf(db(), runId);
    expect(refund!.reconcileResult).toMatchObject({ outcome: "couldnt_check", checkedAt: at(STUCK + RECONCILE_REPEAT_SECONDS).toISOString() });
  });

  it("confirms the Action once the store is back, leaving the Ticket with the Operator", async () => {
    const { ticketId, runId } = await unreadRefund();
    const w = await world();

    await w.pass(STUCK + RECONCILE_REPEAT_SECONDS);

    const [refund, reply] = await actionsOf(db(), runId);
    expect(refund).toMatchObject({ state: "succeeded", reconcileResult: { outcome: "confirmed" } });
    expect(reply!.state).toBe("superseded");
    expect(executeRunsSent(w.sent)).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("doesn't repeat a check that read and found nothing", async () => {
    const { runId, change } = await approvedRun(cancelResult);
    await claimedAndCutOff(change.id);
    const w = await world();
    const reads: string[] = [];
    const watched: SweepDeps = { ...w.deps, store: { ...w.deps.store, readCancelState: async (id) => (reads.push(id), w.store.readCancelState(id)) } };
    w.setClock(STUCK);
    await sweep(watched);
    expect(reads).toHaveLength(1);

    w.setClock(STUCK + RECONCILE_REPEAT_SECONDS * 3);
    await sweep(watched);

    expect(reads).toHaveLength(1);
    expect((await actionsOf(db(), runId))[0]).toMatchObject({ state: "unknown", reconcileResult: { outcome: "not_confirmed" } });
  });

  it("checks an unknown Action that was never checked, once the spacing has passed since it turned unknown", async () => {
    const { runId, change } = await approvedRun(refundResult);
    await claimedAndCutOff(change.id);
    // The executor turned it unknown and stopped before its own check.
    await moveAction({ db: db(), actionId: change.id, from: "executing", to: "unknown", actor: EXECUTOR, now: at(CLAIMED + 1), changes: { failureText: "socket closed" } });
    const w = await world();

    await w.pass(CLAIMED + 2);
    expect(w.refunds).toEqual([]);

    await w.pass(CLAIMED + 1 + RECONCILE_REPEAT_SECONDS);
    expect(w.refunds).toHaveLength(1);
    expect((await actionsOf(db(), runId))[0]).toMatchObject({ state: "succeeded" });
  });
});
