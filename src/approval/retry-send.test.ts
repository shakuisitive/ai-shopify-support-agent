import { randomUUIDv7 } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { resolutionsForTickets } from "../ledger/resolution";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { getAction } from "./actions";
import { decideRun, type Decision } from "./decide-run";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import { retrySend } from "./retry-send";
import { settleUnknown } from "./settle-unknown";
import { actionsOf, anOperator, cannedResult, customerWrites, REFUND_REPLY, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";
import { changeEndedIn } from "./testing/unclear-change";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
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

/** The executor's outside world: the fake store (refunds counted), the connected local Inbox, no tracing. */
async function world() {
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder] });
  const refunds: unknown[] = [];
  const deps: ExecuteRunDeps = {
    db: db(),
    store: {
      ...store,
      buildSnapshot: async () => snapshotOf(),
      createRefund: async (payload) => (refunds.push(payload), store.createRefund(payload)),
    },
    inbox: adapter,
    jobs: recordingJobs().jobs,
    now: () => at(60),
    timeZone: "America/New_York",
    policyConfig,
    tracing: { withTrace: async (_span, work) => ({ value: await work(null), trace: null }) },
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: () => {},
  };
  return { deps, refunds };
}

type SendKind = "clear" | "unclear";

/**
 * Grace asks for a refund; Olive approves it (edited when `decision` says so); the refund goes
 * through and the reply comes back from Gmail `kind`, so the Ticket waits for the Operator.
 */
async function replyFailed(input: { kind?: SendKind; decision?: Decision } = {}) {
  threads += 1;
  const ticketId = await customerWrites(db(), `retry-${threads}`, at(0));
  const runId = await runWith(db(), ticketId, refundResult, at(10));
  const olive = await anOperator(db());
  const decided = await decideRun({ db: db(), runId, operatorId: olive.operatorId, decision: input.decision ?? { kind: "approve" }, now: at(30), jobs: recordingJobs().jobs });
  if (!decided.ok) throw new Error(`decision refused: ${decided.why}`);
  const { deps, refunds } = await world();
  const kind = input.kind ?? "clear";
  await executeRun({ runId, deps: { ...deps, inbox: { ...deps.inbox, send: async () => ({ ok: false as const, kind }) } } });
  const [, reply] = await actionsOf(db(), runId);
  return { ticketId, runId, replyId: reply!.id, olive, deps, refunds };
}

const ticketOf = async (ticketId: string) => (await db().select().from(tickets).where(eq(tickets.id, ticketId)))[0]!;

/** Everything a refused retry must leave as it was. */
async function stateOf(ticketId: string, runId: string) {
  return { ticket: await ticketOf(ticketId), actions: await actionsOf(db(), runId), trail: (await auditTrailForTicket({ db: db(), ticketId })).length };
}

describe("retrySend", () => {
  it("creates a new approved reply with the approved text, links it with one Operator entry, moves the Ticket to executing and queues the Run", async () => {
    const { ticketId, runId, replyId, olive } = await replyFailed();
    const trailBefore = await auditTrailForTicket({ db: db(), ticketId });
    const { jobs, sent } = recordingJobs();

    const result = await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs });

    expect(result).toEqual({ ok: true, actionId: expect.any(String) });
    if (!result.ok) return;
    expect(result.actionId).not.toBe(replyId);
    const [refund, failed, retry] = await actionsOf(db(), runId);
    expect(refund).toMatchObject({ state: "succeeded" });
    expect(failed).toMatchObject({ id: replyId, state: "failed" });
    expect(retry).toMatchObject({ id: result.actionId, kind: "send_reply", seq: 3, state: "approved", retryOfActionId: replyId, ticketId, editedText: null });
    expect(JSON.parse(retry!.payload)).toMatchObject({ actionId: result.actionId, kind: "send_reply", ticketId, variables: { text: REFUND_REPLY } });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "executing" });
    const added = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => !trailBefore.some((b) => b.id === e.id));
    expect(added).toHaveLength(2);
    expect(added).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "send_retried",
          runId,
          actionId: result.actionId,
          relatedActionId: replyId,
          actor: "operator",
          operator: expect.objectContaining({ id: olive.operatorId }),
          fromState: null,
          toState: "approved",
          at: at(600),
        }),
        expect.objectContaining({ kind: "ticket_status", actor: "operator", fromState: "needs_operator", toState: "executing", at: at(600) }),
      ]),
    );
    expect(sent).toEqual([{ name: "executeRun", runId }]);
  });

  it("retries the Operator's edited reply, not the draft", async () => {
    const { runId, replyId, olive } = await replyFailed({ decision: { kind: "approve_edited", text: "Hi Grace, your $36.00 refund is on its way. Sorry again!" } });

    const result = await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });

    expect(result.ok).toBe(true);
    const retry = (await actionsOf(db(), runId))[2]!;
    expect(JSON.parse(retry.payload).variables).toEqual({ text: "Hi Grace, your $36.00 refund is on its way. Sorry again!" });
  });

  it("sends the retried reply once the Run executes, without refunding again or re-checking the order, and answers the Ticket as Operator-handled", async () => {
    const { ticketId, runId, replyId, olive, deps, refunds } = await replyFailed();
    const result = await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });
    if (!result.ok) throw new Error(result.why);
    const unreadableOrder = { ...deps, store: { ...deps.store, buildSnapshot: () => Promise.reject(new Error("store down")) } };

    await executeRun({ runId, deps: unreadableOrder });

    expect(refunds).toHaveLength(1);
    expect(await getAction({ db: db(), actionId: result.actionId })).toMatchObject({ state: "succeeded" });
    expect(await getAction({ db: db(), actionId: replyId })).toMatchObject({ state: "failed" });
    const outbound = await db().select().from(messages).where(eq(messages.ticketId, ticketId));
    expect(outbound.filter((m) => m.actionId !== null)).toEqual([expect.objectContaining({ actionId: result.actionId, newContent: REFUND_REPLY })]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
    expect((await resolutionsForTickets({ db: db(), ticketIds: [ticketId] })).get(ticketId)).toBe("operator_handled");
  });

  it("hands the Ticket back when the retried reply fails too, offering a retry of the new reply only", async () => {
    const { ticketId, runId, replyId, olive, deps } = await replyFailed();
    const first = await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });
    if (!first.ok) throw new Error(first.why);
    await executeRun({ runId, deps: { ...deps, inbox: { ...deps.inbox, send: async () => ({ ok: false as const, kind: "clear" as const }) } } });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });

    const again = (failedActionId: string) =>
      retrySend({ db: db(), failedActionId, operatorId: olive.operatorId, inboxConnected: true, now: at(900), jobs: recordingJobs().jobs });
    expect(await again(replyId)).toMatchObject({ ok: false, why: "already_retried" });
    expect(await again(first.actionId)).toMatchObject({ ok: true });
    expect((await actionsOf(db(), runId)).map((a) => a.seq)).toEqual([1, 2, 3, 4]);
  });

  it("makes a reply settled as It didn't happen retryable", async () => {
    const { ticketId, replyId, olive } = await replyFailed({ kind: "unclear" });
    // The send was unclear: nothing may be retried until the Operator settles it.
    expect(await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(500), jobs: recordingJobs().jobs })).toEqual({
      ok: false,
      why: "not_retryable",
    });
    // Reconcile may already have settled it from the local Inbox; only an unknown reply is the Operator's to settle.
    const settled = await settleUnknown({ db: db(), actionId: replyId, operatorId: olive.operatorId, happened: false, now: at(550) });
    if (!settled.settled) return;

    expect(await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs })).toMatchObject({
      ok: true,
    });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "executing" });
  });

  it("answers a second retry with who retried it and when, changing nothing", async () => {
    const { ticketId, runId, replyId, olive } = await replyFailed();
    const sam = await anOperator(db(), "Sam Rivera");
    await retrySend({ db: db(), failedActionId: replyId, operatorId: sam.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });
    const before = await stateOf(ticketId, runId);
    const { jobs, sent } = recordingJobs();

    expect(await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(601), jobs })).toEqual({
      ok: false,
      why: "already_retried",
      by: "Sam Rivera",
      at: at(600),
    });

    expect(await stateOf(ticketId, runId)).toEqual(before);
    expect(sent).toEqual([]);
  });

  it("lets exactly one of two retries at once through", async () => {
    const { runId, replyId, olive } = await replyFailed();
    const sam = await anOperator(db(), "Sam Rivera");
    const retry = (operatorId: string) =>
      retrySend({ db: db(), failedActionId: replyId, operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });

    const results = await Promise.all([retry(olive.operatorId), retry(sam.operatorId)]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([expect.objectContaining({ ok: false, why: "already_retried" })]);
    expect(await actionsOf(db(), runId)).toHaveLength(3);
  });

  it("refuses while the Inbox is disconnected, changing nothing", async () => {
    const { ticketId, runId, replyId, olive } = await replyFailed();
    const before = await stateOf(ticketId, runId);

    expect(await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: false, now: at(600), jobs: recordingJobs().jobs })).toEqual({
      ok: false,
      why: "inbox_disconnected",
    });
    expect(await stateOf(ticketId, runId)).toEqual(before);
  });

  it("refuses once the Ticket no longer waits for the Operator, changing nothing", async () => {
    const { ticketId, runId, replyId, olive } = await replyFailed();
    await db().update(tickets).set({ status: "processing", statusReasonCode: null }).where(eq(tickets.id, ticketId));
    const before = await stateOf(ticketId, runId);

    expect(await retrySend({ db: db(), failedActionId: replyId, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs })).toEqual({
      ok: false,
      why: "changed_since_seen",
    });
    expect(await stateOf(ticketId, runId)).toEqual(before);
  });

  it.each(["failed", "unknown", "succeeded"] as const)(
    "never retries a reply withdrawn behind a change that ended %s, nor the change itself",
    async (changeState) => {
      const { ticketId, runId, changeId, replyId } = await changeEndedIn(db(), changeState, T0);
      const olive = await anOperator(db());
      const before = await stateOf(ticketId, runId);
      const retry = (failedActionId: string) =>
        retrySend({ db: db(), failedActionId, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });

      expect(await retry(replyId)).toEqual({ ok: false, why: "not_retryable" });
      expect(await retry(changeId)).toEqual({ ok: false, why: "not_retryable" });
      expect(await retry(randomUUIDv7())).toEqual({ ok: false, why: "not_retryable" });
      expect(await retry("not-an-id")).toEqual({ ok: false, why: "not_retryable" });
      expect(await stateOf(ticketId, runId)).toEqual(before);
    },
  );

  it("refuses a failed reply of a reply-only Run once a newer Run exists", async () => {
    threads += 1;
    const ticketId = await customerWrites(db(), `retry-${threads}`, at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(10));
    const { deps } = await world();
    await executeRun({ runId, deps: { ...deps, inbox: { ...deps.inbox, send: async () => ({ ok: false as const, kind: "clear" as const }) } } });
    const [reply] = await actionsOf(db(), runId);
    await customerWrites(db(), `retry-${threads}`, at(90));
    await runWith(db(), ticketId, () => cannedResult({ route: "escalate", reasonCodes: ["low_confidence"], actions: [] }), at(100));
    await db().update(tickets).set({ status: "needs_operator", statusReasonCode: "action_failed" }).where(eq(tickets.id, ticketId));
    const olive = await anOperator(db());

    expect(await retrySend({ db: db(), failedActionId: reply!.id, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs })).toEqual({
      ok: false,
      why: "not_retryable",
    });
  });
});
