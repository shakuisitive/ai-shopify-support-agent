import { describe, expect, it } from "vitest";
import type { ReasonCode } from "../agent/result";
import { decideRun, type Decision } from "../approval/decide-run";
import { executeRun, type ExecuteRunDeps } from "../approval/execute-run";
import { anOperator, cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { snapshotOf } from "../approval/testing/snapshot";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { closeTicket, reopenTicket } from "../inbox/status";
import { untraced } from "../ledger/tracing";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import type { Snapshot } from "../store/snapshot";
import { dayRange } from "./day-range";
import { opsFigures } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
const INBOX = "support@demo-store.test";
// 10:00 on 2026-12-27 in New York.
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

/** The order the canned refund Run plans on, so the fake store can run its refund. */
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

/**
 * The executor's outside world: the fake store and the connected local Inbox. Re-reading the order
 * gives `orderNow` (the Snapshot the canned Runs planned on unless a test says otherwise), or fails
 * as if the store were down when `orderNow` is "unreadable".
 */
async function executor(orderNow: Snapshot | "unreadable" = snapshotOf(), when = at(60)): Promise<ExecuteRunDeps> {
  const inbox = localInboxAdapter({ db: db(), address: INBOX, now: () => when });
  await connectLocalInbox({ db: db(), adapter: inbox, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder] });
  return {
    db: db(),
    store: {
      ...store,
      buildSnapshot: async () => {
        if (orderNow === "unreadable") throw new Error("store unreachable");
        return orderNow;
      },
    },
    inbox,
    jobs: recordingJobs().jobs,
    now: () => when,
    timeZone: NEW_YORK,
    policyConfig,
    tracing: untraced,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: () => {},
  };
}

async function decide(runId: string, decision: Decision, when = at(30)) {
  const operator = await anOperator(db());
  const result = await decideRun({ db: db(), runId, operatorId: operator.operatorId, decision, now: when, jobs: recordingJobs().jobs });
  if (!result.ok) throw new Error(`decision refused: ${result.why}`);
}

async function close(ticketId: string, when = at(200)) {
  const operator = await anOperator(db());
  await closeTicket({ db: db(), ticketId, from: "needs_operator", operatorId: operator.operatorId, now: when });
}

/** Grace writes on `thread` and the agent plans with `build`; returns both ids. */
async function ticketPlannedWith(thread: string, build: Parameters<typeof runWith>[2]) {
  const ticketId = await customerWrites(db(), thread, at(0));
  const runId = await runWith(db(), ticketId, build, at(10));
  return { ticketId, runId };
}

/** An Escalate Run for `reasonCodes`, in the order given. */
const escalated = (...reasonCodes: ReasonCode[]) => () => cannedResult({ route: "escalate", reasonCodes, draft: null });

const figuresFor = (date: string) =>
  opsFigures({ db: db(), cohort: dayRange(date, NEW_YORK), now: at(3600), timeZone: NEW_YORK, saasFeeMicros: null });

describe("opsFigures: Why handed off", () => {
  it("counts each Reason code once per handed-off Ticket, however many of its Runs gave it", async () => {
    // Escalated three times for the same reason, then the Operator closes it.
    const ticketId = await customerWrites(db(), "again-and-again", at(0));
    await runWith(db(), ticketId, escalated("upset_customer"), at(10));
    await customerWrites(db(), "again-and-again", at(20));
    await runWith(db(), ticketId, escalated("upset_customer", "repeated_contact"), at(30));
    await customerWrites(db(), "again-and-again", at(40));
    await runWith(db(), ticketId, escalated("upset_customer"), at(50));
    await close(ticketId);

    expect((await figuresFor("2026-12-27")).whyHandedOff).toEqual([
      { code: "upset_customer", tickets: 1 },
      { code: "repeated_contact", tickets: 1 },
    ]);
  });

  it("ranks the codes by Tickets touched, ties in the wording mapping's order", async () => {
    // Two approved refunds (mutating_action twice) and one escalation for a legal threat.
    for (const thread of ["refund-1", "refund-2"]) {
      const { runId } = await ticketPlannedWith(thread, refundResult);
      await decide(runId, { kind: "approve" });
      await executeRun({ runId, deps: await executor() });
    }
    const legal = await ticketPlannedWith("legal", escalated("upset_customer", "legal_threat"));
    await close(legal.ticketId);

    expect((await figuresFor("2026-12-27")).whyHandedOff).toEqual([
      { code: "mutating_action", tickets: 2 },
      // legal_threat comes before upset_customer in the mapping, whatever order the Run gave them in.
      { code: "legal_threat", tickets: 1 },
      { code: "upset_customer", tickets: 1 },
    ]);
  });

  it("leaves out the codes of a withdrawn Run", async () => {
    // The first plan waits; the customer writes again, which withdraws it, and the agent plans again.
    const ticketId = await customerWrites(db(), "withdrawn", at(0));
    await runWith(db(), ticketId, (id) => ({ ...refundResult(id), reasonCodes: ["mutating_action", "refund_needs_review"] }), at(10));
    await customerWrites(db(), "withdrawn", at(20));
    const rerun = await runWith(db(), ticketId, refundResult, at(25));
    await decide(rerun, { kind: "approve" });
    await executeRun({ runId: rerun, deps: await executor() });

    expect((await figuresFor("2026-12-27")).whyHandedOff).toEqual([{ code: "mutating_action", tickets: 1 }]);
  });

  it("adds the Ticket-level reasons: a rejected plan, a change that didn't go through, an order that changed while waiting", async () => {
    const rejected = await ticketPlannedWith("rejected", refundResult);
    await decide(rejected.runId, { kind: "reject", reason: "will_reply_myself" });
    await close(rejected.ticketId);

    const failed = await ticketPlannedWith("failed", refundResult);
    await decide(failed.runId, { kind: "approve" });
    expect(await executeRun({ runId: failed.runId, deps: await executor("unreadable") })).toEqual({ kind: "order_unreadable" });
    await close(failed.ticketId);

    // The order moves under the plan, and again under the re-run: both plans go stale (withdrawn,
    // so their codes count for nothing) and the Ticket comes to the Operator as order_changed.
    const changed = await ticketPlannedWith("changed", refundResult);
    await decide(changed.runId, { kind: "approve" });
    const moved = snapshotOf({ financialStatus: "REFUNDED" });
    await executeRun({ runId: changed.runId, deps: await executor(moved) });
    const rerun = await runWith(db(), changed.ticketId, refundResult, at(70));
    await decide(rerun, { kind: "approve" }, at(80));
    await executeRun({ runId: rerun, deps: await executor(moved, at(90)) });
    await close(changed.ticketId);

    expect((await figuresFor("2026-12-27")).whyHandedOff).toEqual([
      { code: "mutating_action", tickets: 2 },
      { code: "rejected", tickets: 1 },
      { code: "action_failed", tickets: 1 },
      { code: "order_changed", tickets: 1 },
    ]);
  });

  it("leaves out a reopened Ticket's reopening, Auto-resolved Tickets and Tickets still open", async () => {
    // Came to the Operator as order_changed (both plans went stale), then the customer wrote again
    // and the agent answered on its own: Auto-resolved, so even its order_changed counts for nothing.
    const auto = await ticketPlannedWith("auto", refundResult);
    await decide(auto.runId, { kind: "approve" });
    const moved = snapshotOf({ financialStatus: "REFUNDED" });
    await executeRun({ runId: auto.runId, deps: await executor(moved) });
    const autoRerun = await runWith(db(), auto.ticketId, refundResult, at(70));
    await decide(autoRerun, { kind: "approve" }, at(80));
    await executeRun({ runId: autoRerun, deps: await executor(moved, at(90)) });
    await customerWrites(db(), "auto", at(100));
    const answered = await runWith(db(), auto.ticketId, () => cannedResult(), at(110));
    await executeRun({ runId: answered, deps: await executor(moved, at(130)) });

    // Still waiting for the Operator: not handed off yet.
    await ticketPlannedWith("open", escalated("legal_threat"));

    // Closed, reopened by the Operator, closed again.
    const reopened = await ticketPlannedWith("reopened", escalated("low_confidence"));
    await close(reopened.ticketId, at(100));
    const operator = await anOperator(db());
    await reopenTicket({ db: db(), ticketId: reopened.ticketId, from: "closed", operatorId: operator.operatorId, now: at(110) });
    await close(reopened.ticketId, at(120));

    const { resolution, whyHandedOff } = await figuresFor("2026-12-27");
    expect(resolution).toMatchObject({ auto_resolved: 1, operator_handled: 1, still_open: 1 });
    expect(whyHandedOff).toEqual([{ code: "low_confidence", tickets: 1 }]);
  });

  it("has no codes on a day whose Tickets the agent handled on its own", async () => {
    const { runId } = await ticketPlannedWith("auto-only", () => cannedResult());
    await executeRun({ runId, deps: await executor() });

    const { resolution, whyHandedOff } = await figuresFor("2026-12-27");
    expect(resolution.auto_resolved).toBe(1);
    expect(whyHandedOff).toEqual([]);
  });

  it("has no codes on a day with no Tickets", async () => {
    const { runId } = await ticketPlannedWith("today", refundResult);
    await decide(runId, { kind: "approve" });
    await executeRun({ runId, deps: await executor() });

    expect((await figuresFor("2026-12-27")).whyHandedOff).toHaveLength(1);
    expect((await figuresFor("2026-12-26")).whyHandedOff).toEqual([]);
  });
});
