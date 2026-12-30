import { randomUUIDv7 } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { actions, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { recordFailedRun } from "../ledger/testing/failed-run";
import { buildSendReply, serialisePayload } from "../store/actions";
import { createActions, moveAction, recordReconcileResult } from "./actions";
import { retrySend } from "./retry-send";
import { settleUnknown } from "./settle-unknown";
import { recordingJobs } from "./testing/recording-jobs";
import { actionsOf, anOperator, cannedResult, customerWrites, refundResult, runWith } from "./testing/canned-runs";
import { decideRun } from "./decide-run";
import { transitionTicketStatus } from "../inbox/status";
import { changeEndedIn } from "./testing/unclear-change";
import { ticketRunView } from "./ticket-run-view";
import { listTickets } from "../inbox/queries";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const policy = { getSection: () => undefined };
const CHECK = { checkedAt: at(4).toISOString(), outcome: "couldnt_check", read: "Couldn't check: Shopify couldn't be reached" };

describe("ticketRunView", () => {
  it("reads the latest Run's card and its Actions with what reconcile last found, and nothing settled yet", async () => {
    const { ticketId, runId, changeId, replyId } = await changeEndedIn(db(), "unknown", T0);
    await recordReconcileResult({ db: db(), actionId: changeId, result: CHECK });

    const view = await ticketRunView({ db: db(), ticketId, policy, now: T0 });

    expect(view.card?.run.id).toBe(runId);
    expect(view.actions).toEqual([
      expect.objectContaining({ id: changeId, kind: "update_shipping_address", state: "unknown", failureText: "fetch failed mid-request", reconcileResult: CHECK }),
      expect.objectContaining({ id: replyId, kind: "send_reply", state: "superseded", withdrawnBecause: "change_did_not_succeed" }),
    ]);
    expect(view.settlements.size).toBe(0);
  });

  it("names the Operator who settled an Action, and doesn't count a check that confirmed one", async () => {
    const sam = await anOperator(db(), "Sam Rivera");
    const settled = await changeEndedIn(db(), "unknown", T0);
    await settleUnknown({ db: db(), actionId: settled.changeId, operatorId: sam.operatorId, happened: false, now: at(600) });
    const confirmed = await changeEndedIn(db(), "unknown", T0);
    await moveAction({ db: db(), actionId: confirmed.changeId, from: "unknown", to: "succeeded", actor: { by: "reconcile" }, now: at(600) });

    expect((await ticketRunView({ db: db(), ticketId: settled.ticketId, policy, now: T0 })).settlements).toEqual(
      new Map([[settled.changeId, { by: "Sam Rivera", at: at(600), happened: false }]]),
    );
    expect((await ticketRunView({ db: db(), ticketId: confirmed.ticketId, policy, now: T0 })).settlements.size).toBe(0);
  });

  it("lists an unsettled Action with what reconcile found and its order above a held plan", async () => {
    const { ticketId, changeId } = await changeEndedIn(db(), "unknown", T0);
    await recordReconcileResult({ db: db(), actionId: changeId, result: CHECK });
    // The customer wrote again and a new Auto Run was held for approval.
    const heldRunId = randomUUIDv7();
    await recordFailedRun({ db: db(), runId: heldRunId, ticketId, at: at(60), modelCalls: [] });
    const reply = buildSendReply({ actionId: randomUUIDv7(), ticketId, text: "Your order ships tomorrow." });
    await createActions({
      db: db(),
      runId: heldRunId,
      actions: [{ id: reply.actionId, ticketId, kind: "send_reply", seq: 1, payload: serialisePayload(reply) }],
      state: "awaiting_approval",
      actor: { by: "routing_rules" },
      now: at(61),
    });
    await db().update(tickets).set({ status: "awaiting_approval", statusReasonCode: null }).where(eq(tickets.id, ticketId));

    const view = await ticketRunView({ db: db(), ticketId, policy, now: T0 });

    expect(view.card?.run.id).toBe(heldRunId);
    expect(view.card?.decision.kind).toBe("pending");
    expect(view.card?.unsettled).toEqual([
      expect.objectContaining({
        id: changeId,
        state: "unknown",
        failureText: "fetch failed mid-request",
        reconcileResult: CHECK,
        payload: expect.stringContaining("gid://shopify/Order/5002"),
      }),
    ]);
  });

  it("names the Operator who retried a reply and when, by the new reply, which says what it retries", async () => {
    const { ticketId, replyId } = await changeEndedIn(db(), "succeeded", T0);
    // The reply went out after the change and Gmail refused it.
    await db().update(actions).set({ state: "failed", withdrawnBecause: null }).where(eq(actions.id, replyId));
    const sam = await anOperator(db(), "Sam Rivera");
    const retried = await retrySend({ db: db(), failedActionId: replyId, operatorId: sam.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });
    if (!retried.ok) throw new Error(retried.why);

    const view = await ticketRunView({ db: db(), ticketId, policy, now: T0 });

    expect(view.retries).toEqual(new Map([[retried.actionId, { by: "Sam Rivera", at: at(600) }]]));
    expect(view.actions.map((a) => [a.id, a.retryOfActionId])).toEqual([
      [expect.any(String), null],
      [replyId, null],
      [retried.actionId, replyId],
    ]);
  });

  it("has no card or Actions for a Ticket with no Run", async () => {
    expect(await ticketRunView({ db: db(), ticketId: randomUUIDv7(), policy, now: T0 })).toEqual({
      card: null,
      actions: [],
      settlements: new Map(),
      retries: new Map(),
      resolution: null,
      resolvedBy: { approvedBy: null, editedBy: null },
      costs: { runs: [], totalCostMicros: 0 },
      history: new Map(),
    });
  });
});

describe("ticketRunView: Resolution and cost", () => {
  /** Sends each approved Action of the Run, as the executor would, and marks the Ticket answered. */
  async function sendAll(runId: string, ticketId: string, when: Date) {
    for (const action of await actionsOf(db(), runId)) {
      if (action.state !== "approved") continue;
      await moveAction({ db: db(), actionId: action.id, from: "approved", to: "executing", actor: { by: "executor" }, now: when });
      await moveAction({ db: db(), actionId: action.id, from: "executing", to: "succeeded", actor: { by: "executor" }, now: when });
    }
    await transitionTicketStatus({ db: db(), ticketId, from: "executing", to: "answered", actor: { by: "executor" }, now: when });
  }

  it("names who approved an answered Ticket's plan, and lists each Run's cost from the ledger", async () => {
    const sam = await anOperator(db(), "Sam Rivera");
    const ticketId = await customerWrites(db(), "resolution-approved", T0);
    const runId = await runWith(db(), ticketId, (id) => refundResult(id), at(1));
    const { jobs } = recordingJobs();
    expect(await decideRun({ db: db(), runId, operatorId: sam.operatorId, decision: { kind: "approve" }, now: at(30), jobs })).toEqual({ ok: true });
    await sendAll(runId, ticketId, at(40));

    const view = await ticketRunView({ db: db(), ticketId, policy, now: at(60) });

    expect(view.resolution).toBe("approved");
    expect(view.resolvedBy).toEqual({ approvedBy: "Sam Rivera", editedBy: null });
    expect(view.costs.runs.map((r) => ({ id: r.id, route: r.route }))).toEqual([{ id: runId, route: "approval" }]);
    expect(view.costs.totalCostMicros).toBe(view.costs.runs[0]!.costMicros);
    expect(view.costs.totalCostMicros).toBeGreaterThan(0);
  });

  it("finds an Auto-resolved Ticket with nobody named", async () => {
    const ticketId = await customerWrites(db(), "resolution-auto", T0);
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(1));
    await sendAll(runId, ticketId, at(10));

    const view = await ticketRunView({ db: db(), ticketId, policy, now: at(60) });

    expect(view.resolution).toBe("auto_resolved");
    expect(view.resolvedBy).toEqual({ approvedBy: null, editedBy: null });
  });

  it("gives an untraced Run no link to go dead, however old it is", async () => {
    const ticketId = await customerWrites(db(), "resolution-trace", T0);
    await runWith(db(), ticketId, () => cannedResult({ route: "escalate", reasonCodes: ["legal_threat"] }), at(1));
    const days = (n: number) => new Date(T0.getTime() + n * 86_400_000);

    const view = await ticketRunView({ db: db(), ticketId, policy, now: days(8), traceRetentionDays: 7 });

    expect(view.resolution).toBeNull();
    // Runs recorded without tracing keep no link, so nothing can go dead.
    expect(view.costs.runs.map((r) => r.traceLikelyExpired)).toEqual([false]);
  });

  it("has no Runs and costs nothing before the first Run", async () => {
    const ticketId = await customerWrites(db(), "resolution-none", T0);

    const view = await ticketRunView({ db: db(), ticketId, policy, now: at(60) });

    expect(view).toMatchObject({ card: null, resolution: null, costs: { runs: [], totalCostMicros: 0 } });
  });
});

describe("ticketRunView: the Ticket's history", () => {
  const texts = (fates: { text: string; why: string | null }[] | undefined) => (fates ?? []).map(({ text, why }) => ({ text, why }));

  it("lists every Run's Actions with what became of them: withdrawn by a new Message, rejected, then done", async () => {
    const sam = await anOperator(db(), "Sam Rivera");
    const ticketId = await customerWrites(db(), "history-three-runs", T0);
    const first = await runWith(db(), ticketId, (id) => refundResult(id), at(1));
    await customerWrites(db(), "history-three-runs", at(20));
    const second = await runWith(db(), ticketId, (id) => refundResult(id), at(30));
    const { jobs } = recordingJobs();
    const rejected = await decideRun({
      db: db(),
      runId: second,
      operatorId: sam.operatorId,
      decision: { kind: "reject", reason: "wrong_amount_or_items", note: "Only one mug was broken" },
      now: at(40),
      jobs,
    });
    expect(rejected).toEqual({ ok: true });
    await customerWrites(db(), "history-three-runs", at(50));
    const third = await runWith(db(), ticketId, (id) => refundResult(id), at(60));
    expect(await decideRun({ db: db(), runId: third, operatorId: sam.operatorId, decision: { kind: "approve" }, now: at(70), jobs })).toEqual({ ok: true });
    for (const a of await actionsOf(db(), third)) {
      await moveAction({ db: db(), actionId: a.id, from: "approved", to: "executing", actor: { by: "executor" }, now: at(80) });
      await moveAction({ db: db(), actionId: a.id, from: "executing", to: "succeeded", actor: { by: "executor" }, now: at(80) });
    }

    const view = await ticketRunView({ db: db(), ticketId, policy, now: at(90) });

    expect(view.costs.runs.map((r) => r.id)).toEqual([first, second, third]);
    expect(texts(view.history.get(first))).toEqual([
      { text: "Refund: withdrawn", why: "The customer wrote again" },
      { text: "Reply to the customer: withdrawn", why: "The customer wrote again" },
    ]);
    expect(texts(view.history.get(second))).toEqual([
      { text: "Refund: rejected by Sam Rivera", why: "Wrong amount or items: Only one mug was broken" },
      { text: "Reply to the customer: rejected by Sam Rivera", why: "Wrong amount or items: Only one mug was broken" },
    ]);
    expect(texts(view.history.get(third))).toEqual([
      { text: "Refund: done", why: null },
      { text: "Reply to the customer: done", why: null },
    ]);
  });

  it("keeps a withdrawn Run out of both queues, and shows it only in the history", async () => {
    const ticketId = await customerWrites(db(), "history-withdrawn-off-queues", T0);
    const runId = await runWith(db(), ticketId, (id) => refundResult(id), at(1));
    expect((await listTickets({ db: db(), queue: "awaiting_approval" })).map((t) => t.id)).toContain(ticketId);

    await customerWrites(db(), "history-withdrawn-off-queues", at(20));

    for (const queue of ["awaiting_approval", "needs_operator"] as const) {
      expect((await listTickets({ db: db(), queue })).map((t) => t.id)).not.toContain(ticketId);
    }
    const view = await ticketRunView({ db: db(), ticketId, policy, now: at(30) });
    expect(view.history.get(runId)?.map((f) => f.tone)).toEqual(["withdrawn", "withdrawn"]);
  });

  it("names who settled an unclear change and who retried a failed reply", async () => {
    const { ticketId, runId, changeId, replyId } = await changeEndedIn(db(), "unknown", T0);
    const sam = await anOperator(db(), "Sam Rivera");
    await settleUnknown({ db: db(), actionId: changeId, operatorId: sam.operatorId, happened: true, now: at(600) });
    // The reply was then sent and Gmail refused it.
    await db().update(actions).set({ state: "failed", withdrawnBecause: null }).where(eq(actions.id, replyId));
    const retried = await retrySend({ db: db(), failedActionId: replyId, operatorId: sam.operatorId, inboxConnected: true, now: at(700), jobs: recordingJobs().jobs });
    if (!retried.ok) throw new Error(retried.why);

    const view = await ticketRunView({ db: db(), ticketId, policy, now: at(800) });

    expect(texts(view.history.get(runId))).toEqual([
      { text: "Address change: done, settled by Sam Rivera", why: null },
      { text: "Reply to the customer: didn't go through, retried by Sam Rivera", why: null },
      { text: "Reply to the customer, sent again: approved, queued", why: null },
    ]);
  });
});
