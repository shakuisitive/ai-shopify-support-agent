import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { inbox, messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { markInboxDisconnected } from "../inbox/inbox-connection";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { decideRun } from "./decide-run";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import { retrySend } from "./retry-send";
import { actionsOf, anOperator, customerWrites, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const HOUR = 3600;
const INBOX = "support@demo-store.test";

const mugOrder: EmailedOrder = {
  id: "gid://shopify/Order/5002",
  name: "#5002",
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

let threads = 0;

/** The executor at `now` around the fake store (refunds and order reads counted) and the local Inbox. */
function depsAt(now: Date, counts: { refunds: number; reads: number; sends: number }): ExecuteRunDeps {
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder] });
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => now });
  return {
    db: db(),
    store: {
      ...store,
      buildSnapshot: async () => (counts.reads++, snapshotOf()),
      createRefund: async (payload) => (counts.refunds++, store.createRefund(payload)),
    },
    inbox: { ...adapter, send: async (input) => (counts.sends++, adapter.send(input)) },
    jobs: recordingJobs().jobs,
    now: () => now,
    timeZone: "America/New_York",
    policyConfig,
    tracing: { withTrace: async (_span, work) => ({ value: await work(null), trace: null }) },
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: () => {},
  };
}

/** Grace asks for a refund (or, `replyOnly`, just gets an answer to approve); Olive approves; then the Inbox disconnects. */
async function approvedWhileDisconnected(input: { replyOnly?: boolean } = {}) {
  threads += 1;
  const thread = `defer-${threads}`;
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(0) });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const ticketId = await customerWrites(db(), thread, at(0));
  const build = input.replyOnly ? (id: string) => ({ ...refundResult(id), actions: refundResult(id).actions.slice(1) }) : refundResult;
  const runId = await runWith(db(), ticketId, build, at(10));
  const olive = await anOperator(db());
  const decided = await decideRun({ db: db(), runId, operatorId: olive.operatorId, decision: { kind: "approve" }, now: at(30), jobs: recordingJobs().jobs });
  if (!decided.ok) throw new Error(`decision refused: ${decided.why}`);
  await markInboxDisconnected(db(), at(40));
  const counts = { refunds: 0, reads: 0, sends: 0 };
  const reply = (await actionsOf(db(), runId)).find((a) => a.kind === "send_reply")!;
  return { ticketId, runId, thread, replyId: reply.id, olive, counts };
}

const reconnect = () => db().update(inbox).set({ state: "connected", disconnectedAt: null });
const ticketOf = async (ticketId: string) => (await db().select().from(tickets).where(eq(tickets.id, ticketId)))[0]!;
const replyOf = async (runId: string, replyId: string) => (await actionsOf(db(), runId)).find((a) => a.id === replyId)!;
const entriesAbout = async (ticketId: string, actionId: string) =>
  (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actionId === actionId);

describe("executeRun with the Inbox disconnected before the reply", () => {
  it("defers the reply: it stays approved and unclaimed, the first deferral's time is kept, the Ticket stays executing, nothing is written to the trail", async () => {
    const { ticketId, runId, replyId, counts } = await approvedWhileDisconnected();
    const entriesBefore = await entriesAbout(ticketId, replyId);

    expect(await executeRun({ runId, deps: depsAt(at(60), counts) })).toEqual({ kind: "deferred" });
    expect(counts).toMatchObject({ refunds: 1, sends: 0 });
    expect(await replyOf(runId, replyId)).toMatchObject({ state: "approved", claimedAt: null, deferredSince: at(60) });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "executing" });

    expect(await executeRun({ runId, deps: depsAt(at(2 * HOUR), counts) })).toEqual({ kind: "deferred" });
    expect(counts).toMatchObject({ refunds: 1, sends: 0 });
    expect(await replyOf(runId, replyId)).toMatchObject({ state: "approved", deferredSince: at(60) });
    expect(await entriesAbout(ticketId, replyId)).toEqual(entriesBefore);
  });

  it("doesn't re-read the order for a reply-only plan while the reply is waiting, and does before sending it", async () => {
    const { ticketId, runId, replyId, counts } = await approvedWhileDisconnected({ replyOnly: true });

    expect(await executeRun({ runId, deps: depsAt(at(60), counts) })).toEqual({ kind: "deferred" });
    expect(counts.reads).toBe(0);
    await reconnect();
    expect(await executeRun({ runId, deps: depsAt(at(HOUR), counts) })).toEqual({ kind: "ran" });
    expect(counts).toMatchObject({ reads: 1, sends: 1 });
    expect(await replyOf(runId, replyId)).toMatchObject({ state: "succeeded" });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("sends the deferred reply once the Inbox is reconnected, and the Ticket is answered", async () => {
    const { ticketId, runId, replyId, counts } = await approvedWhileDisconnected();
    await executeRun({ runId, deps: depsAt(at(60), counts) });
    await reconnect();

    expect(await executeRun({ runId, deps: depsAt(at(3 * HOUR), counts) })).toEqual({ kind: "ran" });
    expect(counts).toMatchObject({ refunds: 1, sends: 1 });
    expect(await replyOf(runId, replyId)).toMatchObject({ state: "succeeded", deferredSince: at(60) });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
    const outbound = await db().select().from(messages).where(eq(messages.actionId, replyId));
    expect(outbound).toHaveLength(1);
  });

  it("sends a waiting reply when the Inbox reconnects while the executor is deciding whether to defer it", async () => {
    const { ticketId, runId, replyId, counts } = await approvedWhileDisconnected();
    await executeRun({ runId, deps: depsAt(at(60), counts) });
    await reconnect();
    const deps = depsAt(at(HOUR), counts);
    // The first look at the Inbox still finds it disconnected (another Inbox is asked for); every later one finds it back.
    let looks = 0;
    const realKind = deps.inbox.kind;
    const inbox = Object.defineProperty({ ...deps.inbox }, "kind", { get: () => (looks++ === 0 ? "gmail" : realKind) });

    expect(await executeRun({ runId, deps: { ...deps, inbox } })).toEqual({ kind: "ran" });
    expect(counts.sends).toBe(1);
    expect(await replyOf(runId, replyId)).toMatchObject({ state: "succeeded" });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("withdraws the deferred reply, unsent, when the customer wrote again meanwhile, even before a reconnect", async () => {
    const { ticketId, runId, thread, replyId, counts } = await approvedWhileDisconnected();
    await executeRun({ runId, deps: depsAt(at(60), counts) });
    await customerWrites(db(), thread, at(HOUR));

    await executeRun({ runId, deps: depsAt(at(HOUR + 5), counts) });
    expect(counts.sends).toBe(0);
    expect(await replyOf(runId, replyId)).toMatchObject({ state: "superseded", withdrawnBecause: "new_message" });
    expect((await ticketOf(ticketId)).status).not.toBe("executing");
  });

  it("fails the reply with inbox_disconnected once it has waited the set hours, hands the Ticket over, and lets it be retried after a reconnect", async () => {
    const { ticketId, runId, replyId, olive, counts } = await approvedWhileDisconnected();
    await executeRun({ runId, deps: depsAt(at(60), counts) });

    expect(await executeRun({ runId, deps: depsAt(at(60 + 24 * HOUR - 1), counts) })).toEqual({ kind: "deferred" });
    expect(await executeRun({ runId, deps: depsAt(at(60 + 24 * HOUR), counts) })).toEqual({ kind: "ran" });
    expect(counts.sends).toBe(0);
    expect(await replyOf(runId, replyId)).toMatchObject({
      state: "failed",
      claimedAt: null,
      failureReasonCode: "inbox_disconnected",
      failureText: expect.stringContaining("24 hours"),
      withdrawnBecause: null,
    });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
    expect(await entriesAbout(ticketId, replyId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "action_state", actor: "executor", fromState: "approved", toState: "failed", at: at(60 + 24 * HOUR) })]),
    );

    await reconnect();
    const retried = await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(25 * HOUR), jobs: recordingJobs().jobs });
    expect(retried).toMatchObject({ ok: true });
  });
});
