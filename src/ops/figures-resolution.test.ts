import { describe, expect, it } from "vitest";
import { decideRun, type Decision } from "../approval/decide-run";
import { executeRun, type ExecuteRunDeps } from "../approval/execute-run";
import { anOperator, cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { snapshotOf } from "../approval/testing/snapshot";
import { ticketRunView } from "../approval/ticket-run-view";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { closeTicket, transitionTicketStatus } from "../inbox/status";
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
 * gives `orderNow`: the Snapshot the canned Runs planned on, unless a test says the order changed.
 */
async function executor(orderNow: Snapshot = snapshotOf()): Promise<ExecuteRunDeps> {
  const inbox = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter: inbox, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder] });
  return {
    db: db(),
    store: { ...store, buildSnapshot: async () => orderNow },
    inbox,
    jobs: recordingJobs().jobs,
    now: () => at(60),
    timeZone: NEW_YORK,
    policyConfig,
    tracing: untraced,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: () => {},
  };
}

async function decide(runId: string, decision: Decision) {
  const operator = await anOperator(db());
  const result = await decideRun({ db: db(), runId, operatorId: operator.operatorId, decision, now: at(30), jobs: recordingJobs().jobs });
  if (!result.ok) throw new Error(`decision refused: ${result.why}`);
}

/** Grace writes on `thread` and the agent plans with `build`; returns both ids. */
async function ticketPlannedWith(thread: string, build: Parameters<typeof runWith>[2]) {
  const ticketId = await customerWrites(db(), thread, at(0));
  const runId = await runWith(db(), ticketId, build, at(10));
  return { ticketId, runId };
}

const figuresFor = (date: string) =>
  opsFigures({ db: db(), cohort: dayRange(date, NEW_YORK), now: at(3600), timeZone: NEW_YORK, saasFeeMicros: null });

const resolutionInView = async (ticketId: string) =>
  (await ticketRunView({ db: db(), ticketId, policy: { getSection: () => undefined }, now: at(3600) })).resolution;

describe("opsFigures: Resolution", () => {
  it("counts the day's Tickets by Resolution, Still open and No Resolution, agreeing with each Ticket view", async () => {
    const auto = await ticketPlannedWith("auto", () => cannedResult());
    await executeRun({ runId: auto.runId, deps: await executor() });

    const approved = await ticketPlannedWith("approved", refundResult);
    await decide(approved.runId, { kind: "approve" });
    await executeRun({ runId: approved.runId, deps: await executor() });

    const edited = await ticketPlannedWith("edited", refundResult);
    await decide(edited.runId, { kind: "approve_edited", text: "Hi Grace, the refund for both mugs is on its way. Sorry!" });
    await executeRun({ runId: edited.runId, deps: await executor() });

    const handled = await ticketPlannedWith("handled", refundResult);
    await decide(handled.runId, { kind: "reject", reason: "will_reply_myself" });
    const operator = await anOperator(db());
    await closeTicket({ db: db(), ticketId: handled.ticketId, from: "needs_operator", operatorId: operator.operatorId, now: at(90) });

    const open = await ticketPlannedWith("open", refundResult);

    // Closed with nothing sent and no decision: no part of the app does this today, which is why
    // the row shows only when it isn't zero.
    const nothing = await customerWrites(db(), "nothing", at(0));
    await transitionTicketStatus({ db: db(), ticketId: nothing, from: "processing", to: "closed", actor: { by: "sweep" }, now: at(5) });

    const { volume, resolution } = await figuresFor("2026-12-27");

    expect(resolution).toEqual({
      auto_resolved: 1,
      approved: 1,
      edited: 1,
      operator_handled: 1,
      still_open: 1,
      no_resolution: 1,
    });
    expect(Object.values(resolution).reduce((a, b) => a + b, 0)).toBe(volume.tickets);
    expect(
      await Promise.all([auto, approved, edited, handled, open].map((t) => t.ticketId).concat(nothing).map(resolutionInView)),
    ).toEqual(["auto_resolved", "approved", "edited", "operator_handled", null, null]);
  });

  it("gives an Operator's approval nothing when the plan they approved was withdrawn, as the Ticket view does", async () => {
    const { ticketId, runId } = await ticketPlannedWith("withdrawn", refundResult);
    await decide(runId, { kind: "approve" });
    // The order changed before the refund went out: the approved plan goes stale and the agent plans again.
    const moved = snapshotOf({ financialStatus: "REFUNDED" });
    expect(await executeRun({ runId, deps: await executor(moved) })).toEqual({ kind: "stale" });

    expect((await figuresFor("2026-12-27")).resolution).toMatchObject({ still_open: 1, approved: 0 });

    const rerunId = await runWith(db(), ticketId, () => cannedResult(), at(70));
    await executeRun({ runId: rerunId, deps: await executor(moved) });

    expect(await resolutionInView(ticketId)).toBe("auto_resolved");
    expect((await figuresFor("2026-12-27")).resolution).toEqual({
      auto_resolved: 1,
      approved: 0,
      edited: 0,
      operator_handled: 0,
      still_open: 0,
      no_resolution: 0,
    });
  });

  it("counts only the day's Tickets, and is all zeros on a day with none", async () => {
    await ticketPlannedWith("today", refundResult);

    expect((await figuresFor("2026-12-27")).resolution.still_open).toBe(1);
    expect((await figuresFor("2026-12-26")).resolution).toEqual({
      auto_resolved: 0,
      approved: 0,
      edited: 0,
      operator_handled: 0,
      still_open: 0,
      no_resolution: 0,
    });
  });
});
