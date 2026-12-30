import { describe, expect, it } from "vitest";
import { moveAction } from "../approval/actions";
import { decideRun, type Decision } from "../approval/decide-run";
import { executeRun, type ExecuteRunDeps } from "../approval/execute-run";
import { retrySend } from "../approval/retry-send";
import { settleUnknown } from "../approval/settle-unknown";
import { actionsOf, anOperator, cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { snapshotOf } from "../approval/testing/snapshot";
import { useTestDb } from "../db/testing/test-db";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { untraced } from "../ledger/tracing";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { dayRange } from "./day-range";
import { opsFigures, type ActionRow } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
const INBOX = "support@demo-store.test";
// 10:00 on 2026-12-27 in New York.
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const DAY = 86_400;

let threads = 0;
const nextThread = () => `actions-${(threads += 1)}`;

/**
 * The executor's world: the fake store reading order #5002 as `snapshot` (as planned unless
 * changed), the connected local Inbox sending as `send` says, no tracing.
 */
async function executor(over: { send?: "clear" | "unclear"; snapshot?: ReturnType<typeof snapshotOf> } = {}): Promise<ExecuteRunDeps> {
  const inbox = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter: inbox, now: at(0) });
  const store = createFakeStore({ now: T0 });
  const failing = over.send;
  return {
    db: db(),
    store: { ...store, buildSnapshot: async () => over.snapshot ?? snapshotOf() },
    inbox: failing ? { ...inbox, send: async () => ({ ok: false as const, kind: failing }) } : inbox,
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

/** Grace asks for a refund on `writtenAt`: an Approval Run whose refund and reply wait for the Operator. */
async function refundPlan(writtenAt = at(0)) {
  const thread = nextThread();
  const ticketId = await customerWrites(db(), thread, writtenAt);
  const runId = await runWith(db(), ticketId, refundResult, new Date(writtenAt.getTime() + 10_000));
  return { thread, ticketId, runId };
}

async function decide(runId: string, decision: Decision) {
  const olive = await anOperator(db());
  const decided = await decideRun({ db: db(), runId, operatorId: olive.operatorId, decision, now: at(30), jobs: recordingJobs().jobs });
  if (!decided.ok) throw new Error(`decision refused: ${decided.why}`);
  return olive;
}

/** A refund plan the Operator approved (edited when `decision` says so), then run with the reply sent as `send` says. */
async function approvedAndRun(decision: Decision = { kind: "approve" }, send?: "clear" | "unclear") {
  const { ticketId, runId } = await refundPlan();
  const olive = await decide(runId, decision);
  await executeRun({ runId, deps: await executor({ send }) });
  return { ticketId, runId, olive };
}

const figuresFor = (date: string) =>
  opsFigures({ db: db(), cohort: dayRange(date, NEW_YORK), now: at(2 * DAY), timeZone: NEW_YORK, saasFeeMicros: null });

const counts = (over: Partial<Record<ActionRow, number>> = {}): Record<ActionRow, number> => ({
  succeeded: 0,
  failed: 0,
  unknown: 0,
  rejected: 0,
  superseded: 0,
  stale: 0,
  in_progress: 0,
  ...over,
});

describe("opsFigures: Actions", () => {
  it("counts no Actions on a day with no Tickets", async () => {
    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts());
  });

  it("counts the Auto reply that went out as succeeded", async () => {
    const ticketId = await customerWrites(db(), nextThread(), at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(1));
    await executeRun({ runId, deps: await executor() });

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ succeeded: 1 }));
  });

  it("counts Actions awaiting approval, approved or executing together as in progress", async () => {
    await refundPlan();
    const { runId } = await refundPlan();
    await decide(runId, { kind: "approve" });
    const [refund] = await actionsOf(db(), (await refundPlan()).runId);
    await decide(refund!.runId, { kind: "approve" });
    const claimed = await moveAction({ db: db(), actionId: refund!.id, from: "approved", to: "executing", actor: { by: "executor" }, now: at(40) });
    expect(claimed.moved).toBe(true);

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ in_progress: 6 }));
  });

  it("counts a rejected plan's Actions as rejected and a plan withdrawn by the customer writing again as superseded", async () => {
    const rejected = await refundPlan();
    await decide(rejected.runId, { kind: "reject", reason: "policy_disallows" });
    const withdrawn = await refundPlan();
    await customerWrites(db(), withdrawn.thread, at(20));

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ rejected: 2, superseded: 2 }));
  });

  it("counts an approved plan whose order changed before it ran as stale", async () => {
    const { runId } = await refundPlan();
    await decide(runId, { kind: "approve" });
    const changed = snapshotOf({ fulfillmentStatus: "FULFILLED" });
    await executeRun({ runId, deps: await executor({ snapshot: changed }) });

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ stale: 2 }));
  });

  it("counts a reply that didn't go through as failed and one whose outcome is unclear as unknown, then as settled", async () => {
    await approvedAndRun({ kind: "approve" }, "clear");
    const unclear = await approvedAndRun({ kind: "approve" }, "unclear");

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ succeeded: 2, failed: 1, unknown: 1 }));

    const [, reply] = await actionsOf(db(), unclear.runId);
    const settled = await settleUnknown({ db: db(), actionId: reply!.id, operatorId: unclear.olive.operatorId, happened: false, now: at(600) });
    expect(settled.settled).toBe(true);

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ succeeded: 2, failed: 2 }));
  });

  it("counts a retried reply as its own Action beside the one that failed", async () => {
    const { runId, olive } = await approvedAndRun({ kind: "approve" }, "clear");
    const [, failed] = await actionsOf(db(), runId);
    const retried = await retrySend({ db: db(), failedActionId: failed!.id, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });
    expect(retried.ok).toBe(true);

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ succeeded: 1, failed: 1, in_progress: 1 }));

    await executeRun({ runId, deps: await executor() });

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ succeeded: 2, failed: 1 }));
  });

  it("counts only the Actions of Tickets that arrived on the day, whenever the Actions ended", async () => {
    await refundPlan(at(-DAY));
    await refundPlan();

    expect((await figuresFor("2026-12-27")).actions.byState).toEqual(counts({ in_progress: 2 }));
    expect((await figuresFor("2026-12-26")).actions.byState).toEqual(counts({ in_progress: 2 }));
  });
});

describe("opsFigures: edit rate", () => {
  const EDITED = { kind: "approve_edited", text: "Hi Grace, your $36.00 refund is on its way. Sorry about the mugs!" } as const;

  it("has no approved Runs when the Operator approved nothing, an Auto reply and a rejected plan included", async () => {
    const ticketId = await customerWrites(db(), nextThread(), at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(1));
    await executeRun({ runId, deps: await executor() });
    const rejected = await refundPlan();
    await decide(rejected.runId, { kind: "reject", reason: "will_reply_myself" });
    await refundPlan();

    expect((await figuresFor("2026-12-27")).actions).toMatchObject({ approvedRuns: 0, editedRuns: 0 });
  });

  it("counts the Runs the Operator approved and, of those, the ones whose reply they edited", async () => {
    await approvedAndRun();
    await approvedAndRun();
    await approvedAndRun(EDITED);

    expect((await figuresFor("2026-12-27")).actions).toMatchObject({ approvedRuns: 3, editedRuns: 1 });
  });

  it("counts a Run once when its edited reply failed and was retried", async () => {
    const { runId, olive } = await approvedAndRun(EDITED, "clear");
    const [, failed] = await actionsOf(db(), runId);
    const retried = await retrySend({ db: db(), failedActionId: failed!.id, operatorId: olive.operatorId, inboxConnected: true, now: at(600), jobs: recordingJobs().jobs });
    expect(retried.ok).toBe(true);
    await executeRun({ runId, deps: await executor() });

    expect((await figuresFor("2026-12-27")).actions).toMatchObject({ approvedRuns: 1, editedRuns: 1 });
  });

  it("counts a Run the Operator approved even when its order changed before it ran", async () => {
    const { runId } = await refundPlan();
    await decide(runId, EDITED);
    await executeRun({ runId, deps: await executor({ snapshot: snapshotOf({ fulfillmentStatus: "FULFILLED" }) }) });

    expect((await figuresFor("2026-12-27")).actions).toMatchObject({ approvedRuns: 1, editedRuns: 1 });
  });

  it("counts an Auto Run held for approval behind a failed reply once the Operator approves it", async () => {
    const thread = nextThread();
    const ticketId = await customerWrites(db(), thread, at(0));
    const firstRun = await runWith(db(), ticketId, () => cannedResult(), at(1));
    await executeRun({ runId: firstRun, deps: await executor({ send: "clear" }) });
    await customerWrites(db(), thread, at(20));
    const heldRun = await runWith(db(), ticketId, () => cannedResult(), at(21));
    await decide(heldRun, { kind: "approve_edited", text: "Your order #5002 shipped yesterday; here is the tracking link." });

    expect((await figuresFor("2026-12-27")).actions).toMatchObject({ approvedRuns: 1, editedRuns: 1 });
  });

  it("agrees with the Resolution block on which approved Tickets were edited", async () => {
    await approvedAndRun();
    await approvedAndRun();
    await approvedAndRun(EDITED);

    const figures = await figuresFor("2026-12-27");
    expect(figures.resolution).toMatchObject({ approved: 2, edited: 1 });
    expect(figures.actions).toMatchObject({ approvedRuns: 3, editedRuns: 1 });
  });

  it("counts only the Runs of Tickets that arrived on the day", async () => {
    const yesterday = await refundPlan(at(-DAY));
    await decide(yesterday.runId, EDITED);
    await approvedAndRun();

    expect((await figuresFor("2026-12-27")).actions).toMatchObject({ approvedRuns: 1, editedRuns: 0 });
    expect((await figuresFor("2026-12-26")).actions).toMatchObject({ approvedRuns: 1, editedRuns: 1 });
  });
});
