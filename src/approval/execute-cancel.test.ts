import { randomUUIDv7 } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { auditTrailForTicket } from "../ledger/audit-entries";
import type { Tracing } from "../ledger/tracing";
import { buildCancelOrder, buildSendReply } from "../store/actions";
import { createFakeStore, type FakeStoreOptions } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import type { CancelOrderPayload } from "../store/writes";
import { decideRun } from "./decide-run";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import { pollCancel, type PollCancelDeps } from "./poll-cancel";
import { actionsOf, anOperator, cannedResult, customerWrites, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const INBOX = "support@demo-store.test";
const TRACE = { traceId: "0193f1c2-7a4b-7c3d-9e8f-0a1b2c3d4e5f", traceUrl: "https://laminar.test/traces/1" };
const CANCEL_REPLY = "Hi Grace, order #5092 is cancelled and your money is on its way back.";
const ORDER = "gid://shopify/Order/5092";

/** Order #5092 (an id the shared orders leave free), unfulfilled, so the fake store can cancel it. */
const mugOrder: EmailedOrder = {
  id: ORDER,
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

/** The Snapshot of `orderId` the cancel Runs plan on, and the freshness check reads back. */
const planned = (orderId: string) => snapshotOf({ orderId, name: `#${orderId.split("/").pop()}` });

/** An Approval Run that cancels the order (#5092 unless named) with a refund and tells Grace. */
const cancelResult = (orderId: string) => (ticketId: string) =>
  cannedResult({
    intents: ["cancel_order"],
    route: "approval",
    reasonCodes: ["mutating_action"],
    snapshot: planned(orderId),
    actions: [
      buildCancelOrder({ actionId: randomUUIDv7(), ticketId, orderId, refund: true }),
      buildSendReply({ actionId: randomUUIDv7(), ticketId, text: CANCEL_REPLY }),
    ],
  });

let threads = 0;

/** Grace asks to cancel on a new thread, a Run plans it and an Operator approves it. */
async function approvedCancel(orderId = ORDER) {
  threads += 1;
  const ticketId = await customerWrites(db(), `cancel-${threads}`, at(0));
  const runId = await runWith(db(), ticketId, cancelResult(orderId), at(10));
  const operator = await anOperator(db());
  const decided = await decideRun({ db: db(), runId, operatorId: operator.operatorId, decision: { kind: "approve" }, now: at(30), jobs: recordingJobs().jobs });
  if (!decided.ok) throw new Error(`decision refused: ${decided.why}`);
  return { ticketId, runId };
}

/** The fake store, the connected local Inbox, a recording job port and a tracer; the clock is set per call. */
async function world(storeOptions: Pick<FakeStoreOptions, "unreachable" | "unclear"> = {}, extraOrders: EmailedOrder[] = [mugOrder]) {
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders, ...storeOptions });
  const recorded = recordingJobs();
  const cancels: CancelOrderPayload[] = [];
  const spans: { name: string; sessionId: string }[] = [];
  const logged: string[] = [];
  const tracing: Pick<Tracing, "withTrace"> = {
    withTrace: async (span, work) => {
      spans.push(span);
      return { value: await work(TRACE), trace: TRACE };
    },
  };
  let clock = at(60);
  const execute: ExecuteRunDeps = {
    db: db(),
    store: {
      ...store,
      buildSnapshot: async (orderId) => planned(orderId),
      startCancel: async (payload) => (cancels.push(payload), store.startCancel(payload)),
    },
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
  const poll: PollCancelDeps = {
    db: db(),
    store,
    inbox: adapter,
    bodyMaxChars: 8000,
    jobs: recorded.jobs,
    now: () => clock,
    tracing,
    cancelPollMaxSeconds: 120,
    log: (line) => logged.push(line),
  };
  const setClock = (when: Date) => {
    clock = when;
  };
  return { store, execute, poll, sent: recorded.sent, cancels, spans, logged, setClock };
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

describe("executeRun with an approved cancel", () => {
  it("sends the stored payload byte for byte, keeps Shopify's job id, sends the poll job and holds the reply", async () => {
    const { ticketId, runId } = await approvedCancel();
    const w = await world();
    const [stored] = await actionsOf(db(), runId);

    const out = await executeRun({ runId, deps: w.execute });
    expect(out).toEqual({ kind: "cancel_started" });

    expect(w.cancels.map((p) => JSON.stringify(p))).toEqual([stored!.payload]);
    const [cancel, reply] = await actionsOf(db(), runId);
    expect(cancel).toMatchObject({ state: "executing", outsideRef: "gid://shopify/Job/fake-1", claimedAt: at(60) });
    expect(reply!.state).toBe("approved");
    expect(w.sent).toEqual([{ name: "pollCancel", actionId: cancel!.id, attempt: 1, startAfter: at(62) }]);
    expect(await outboundOf(ticketId)).toEqual([]);
    expect((await ticketOf(ticketId)).status).toBe("executing");
  });
});

describe("executeRun when Shopify won't cancel", () => {
  it("fails the cancel with Shopify's words for an order with outstanding fulfillments, withdraws the reply and hands the Ticket over", async () => {
    const shipped: EmailedOrder = { ...mugOrder, id: "gid://shopify/Order/5093", name: "#5093", fulfillmentStatus: "FULFILLED" };
    const { ticketId, runId } = await approvedCancel(shipped.id);
    const w = await world({}, [shipped]);

    expect(await executeRun({ runId, deps: w.execute })).toEqual({ kind: "ran" });

    const [cancel, reply] = await actionsOf(db(), runId);
    expect(cancel).toMatchObject({ state: "failed", failureText: "Cannot cancel an order that has outstanding fulfillments", outsideRef: null });
    expect(reply!.state).toBe("superseded");
    expect(w.sent).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

});

/** Starts the approved cancel at 60 s, as `executeRun` does; returns the cancel's id. */
async function startedCancel(w: Awaited<ReturnType<typeof world>>, runId: string): Promise<string> {
  w.setClock(at(60));
  expect(await executeRun({ runId, deps: w.execute })).toEqual({ kind: "cancel_started" });
  const [cancel] = await actionsOf(db(), runId);
  return cancel!.id;
}

/** A look at the job at `seconds` after T0. */
function look(w: Awaited<ReturnType<typeof world>>, actionId: string, attempt: number, seconds: number, deps: LookDeps = {}) {
  w.setClock(at(seconds));
  return pollCancel({ actionId, attempt, deps: { ...w.poll, ...deps, store: { ...w.poll.store, ...deps.store } } });
}

type LookDeps = Partial<Omit<PollCancelDeps, "store">> & { store?: Partial<PollCancelDeps["store"]> };

const neverDone: LookDeps = { store: { pollJob: async () => ({ done: false }) } };

describe("pollCancel", () => {
  it("looks again with a growing wait while Shopify's job runs, then succeeds the cancel and sends executeRun, which sends the reply", async () => {
    const { ticketId, runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);

    // The fake store's job isn't done on its first look.
    expect(await look(w, cancelId, 1, 62)).toEqual({ kind: "waiting" });
    expect((await actionsOf(db(), runId))[0]!.state).toBe("executing");
    expect(await look(w, cancelId, 2, 66)).toEqual({ kind: "succeeded" });

    expect(w.sent).toEqual([
      { name: "pollCancel", actionId: cancelId, attempt: 1, startAfter: at(62) },
      { name: "pollCancel", actionId: cancelId, attempt: 2, startAfter: at(66) },
      { name: "executeRun", runId },
    ]);
    expect((await actionsOf(db(), runId))[0]).toMatchObject({ state: "succeeded", outsideRef: "gid://shopify/Job/fake-1" });
    expect((await ticketOf(ticketId)).status).toBe("executing");

    w.setClock(at(67));
    expect(await executeRun({ runId, deps: w.execute })).toEqual({ kind: "ran" });
    expect((await actionsOf(db(), runId))[1]!.state).toBe("succeeded");
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([CANCEL_REPLY]);
    expect((await ticketOf(ticketId)).status).toBe("answered");
  });

  it("doubles the wait up to 30 s and makes the last look at the deadline", async () => {
    const { runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);

    const looks: [number, number][] = [[1, 62], [2, 66], [3, 74], [4, 90], [5, 120], [6, 150]];
    for (const [attempt, seconds] of looks) expect(await look(w, cancelId, attempt, seconds, neverDone)).toEqual({ kind: "waiting" });

    const resent = w.sent.filter((j) => j.name === "pollCancel").map((j) => [j.attempt, (j.startAfter.getTime() - T0.getTime()) / 1000]);
    expect(resent).toEqual([[1, 62], [2, 66], [3, 74], [4, 90], [5, 120], [6, 150], [7, 180]]);
    expect((await actionsOf(db(), runId))[0]!.state).toBe("executing");
  });

  it("turns the cancel unknown once CANCEL_POLL_MAX_SECONDS have passed since its claim, withdraws the reply and hands the Ticket over", async () => {
    const { ticketId, runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);
    const before = w.sent.length;

    expect(await look(w, cancelId, 7, 180, neverDone)).toEqual({ kind: "timed_out" });

    const [cancel, reply] = await actionsOf(db(), runId);
    expect(cancel).toMatchObject({ state: "unknown", outsideRef: "gid://shopify/Job/fake-1" });
    expect(cancel!.failureText).toMatch(/Shopify didn't say the cancel was done within 120 seconds/);
    expect(cancel!.reconcileResult).toEqual({ checkedAt: at(180).toISOString(), outcome: "not_confirmed", read: "The order is not cancelled" });
    expect(reply).toMatchObject({ state: "superseded", withdrawnBecause: "change_did_not_succeed" });
    expect(w.sent.length).toBe(before);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
    expect(await outboundOf(ticketId)).toEqual([]);
  });

  it("confirms a timed-out cancel the order reads as cancelled, then sends executeRun, which sends the reply", async () => {
    const { ticketId, runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);
    // Shopify finished the job, but no look of ours saw it done.
    const jobId = (await actionsOf(db(), runId))[0]!.outsideRef!;
    await w.store.pollJob(jobId);
    await w.store.pollJob(jobId);

    expect(await look(w, cancelId, 7, 180, neverDone)).toEqual({ kind: "reconciled" });

    const [cancel, reply] = await actionsOf(db(), runId);
    expect(cancel).toMatchObject({ state: "succeeded", outsideRef: jobId, reconcileResult: { checkedAt: at(180).toISOString(), outcome: "confirmed" } });
    expect(reply!.state).toBe("approved");
    expect(w.sent.at(-1)).toEqual({ name: "executeRun", runId });
    const moves = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actionId === cancelId).map((e) => `${e.fromState}→${e.toState} by ${e.actor}`);
    expect(moves).toEqual(expect.arrayContaining(["executing→unknown by executor", "unknown→succeeded by reconcile"]));

    w.setClock(at(181));
    expect(await executeRun({ runId, deps: w.execute })).toEqual({ kind: "ran" });
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([CANCEL_REPLY]);
    expect((await ticketOf(ticketId)).status).toBe("answered");
  });

  it("leaves a running cancel alone when executeRun is sent again while it is polled", async () => {
    const { runId } = await approvedCancel();
    const w = await world();
    await startedCancel(w, runId);

    w.setClock(at(63));
    expect(await executeRun({ runId, deps: w.execute })).toEqual({ kind: "in_progress" });
    expect(w.cancels).toHaveLength(1);
    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["executing", "approved"]);
  });

  it("turns a timed-out cancel unknown but leaves a Ticket the customer wrote on meanwhile in its new status", async () => {
    const { ticketId, runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);
    await customerWrites(db(), `cancel-${threads}`, at(100));

    expect(await look(w, cancelId, 7, 180, neverDone)).toEqual({ kind: "timed_out" });

    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["unknown", "superseded"]);
    expect((await ticketOf(ticketId)).status).toBe("processing");
  });

  it("still succeeds a cancel whose job is done at the deadline's look", async () => {
    const { runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);
    await look(w, cancelId, 1, 62);

    expect(await look(w, cancelId, 2, 400)).toEqual({ kind: "succeeded" });
  });

  it("keeps looking when a look can't reach Shopify, without saying why in the log", async () => {
    const { runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);
    const unreachable: LookDeps = { store: { pollJob: () => Promise.reject(new Error("socket hang up at secret-host")) } };

    expect(await look(w, cancelId, 1, 62, unreachable)).toEqual({ kind: "waiting" });

    expect(w.sent.at(-1)).toEqual({ name: "pollCancel", actionId: cancelId, attempt: 2, startAfter: at(66) });
    expect((await actionsOf(db(), runId))[0]!.state).toBe("executing");
    expect(w.logged.join("\n")).not.toContain("secret-host");
  });

  it("runs in a trace under the Ticket's session and puts the trace id on the audit entries it writes", async () => {
    const { ticketId, runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);
    await look(w, cancelId, 1, 62);
    await look(w, cancelId, 2, 66);

    expect(w.spans.filter((s) => s.name === "poll-cancel")).toEqual([
      { name: "poll-cancel", sessionId: ticketId },
      { name: "poll-cancel", sessionId: ticketId },
    ]);
    const succeeded = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actionId === cancelId && e.toState === "succeeded");
    expect(succeeded).toEqual([expect.objectContaining({ traceId: TRACE.traceId, actor: "executor" })]);
  });

  it("exits without looking when the cancel is no longer running, or the Action isn't one", async () => {
    const { runId } = await approvedCancel();
    const w = await world();
    const cancelId = await startedCancel(w, runId);
    await look(w, cancelId, 1, 62);
    await look(w, cancelId, 2, 66);
    const sentBefore = w.sent.length;
    let looked = 0;
    const counting: LookDeps = { store: { pollJob: async () => (looked++, { done: true }) } };

    expect(await look(w, cancelId, 3, 70, counting)).toEqual({ kind: "not_running" });
    const [, reply] = await actionsOf(db(), runId);
    expect(await look(w, reply!.id, 1, 70, counting)).toEqual({ kind: "not_running" });
    expect(await look(w, "not-an-id", 1, 70, counting)).toEqual({ kind: "unknown_action" });
    expect(await look(w, randomUUIDv7(), 1, 70, counting)).toEqual({ kind: "unknown_action" });
    expect(looked).toBe(0);
    expect(w.sent.length).toBe(sentBefore);
  });
});
