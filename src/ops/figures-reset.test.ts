import { describe, expect, it } from "vitest";
import { decideRun } from "../approval/decide-run";
import { executeRun, type ExecuteRunDeps } from "../approval/execute-run";
import { anOperator, cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { snapshotOf } from "../approval/testing/snapshot";
import { useTestDb } from "../db/testing/test-db";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { resetTicketData } from "../inbox/reset";
import { untraced } from "../ledger/tracing";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { dayRange } from "./day-range";
import { opsFigures } from "./figures";
import { reportMarkdown } from "./report-markdown";

const db = useTestDb();
const NEW_YORK = "America/New_York";
const INBOX = "support@demo-store.test";
// 10:00 on 2026-12-27 in New York.
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const inbox = () => localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });

function executor(): ExecuteRunDeps {
  return {
    db: db(),
    store: { ...createFakeStore({ now: T0 }), buildSnapshot: async () => snapshotOf() },
    inbox: inbox(),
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

/** Today's figures, with a fee set so the comparison is read too. */
const today = () =>
  opsFigures({ db: db(), cohort: dayRange("2026-12-27", NEW_YORK), now: at(3600), timeZone: NEW_YORK, saasFeeMicros: 990_000 });

describe("opsFigures after tickets:reset", () => {
  it("reads every figure of the day as zero, and the Markdown says no Tickets arrived", async () => {
    await connectLocalInbox({ db: db(), adapter: inbox(), now: at(0) });
    // An Auto reply that went out, and a refund the Operator edited and approved.
    const autoRun = await runWith(db(), await customerWrites(db(), "reset-1", at(0)), () => cannedResult(), at(1));
    await executeRun({ runId: autoRun, deps: executor() });
    const refundRun = await runWith(db(), await customerWrites(db(), "reset-2", at(5)), refundResult, at(10));
    const olive = await anOperator(db());
    const decided = await decideRun({
      db: db(),
      runId: refundRun,
      operatorId: olive.operatorId,
      decision: { kind: "approve_edited", text: "Hi, your refund is on its way." },
      now: at(30),
      jobs: recordingJobs().jobs,
    });
    expect(decided.ok).toBe(true);
    await executeRun({ runId: refundRun, deps: executor() });

    const before = await today();
    expect(before.volume.tickets).toBe(2);
    expect(before.cost.totalMicros).toBeGreaterThan(0);
    expect(before.spendIncurredMicros).toBeGreaterThan(0);
    expect(before.actions).toMatchObject({ approvedRuns: 1, editedRuns: 1 });
    expect(before.resolution).toMatchObject({ auto_resolved: 1, edited: 1 });

    await resetTicketData({ db: db(), adapter: inbox(), now: at(120) });

    const after = await today();
    expect(after).toEqual({
      volume: { tickets: 0, inboundMessages: 0, runs: 0 },
      resolution: { auto_resolved: 0, approved: 0, edited: 0, operator_handled: 0, still_open: 0, no_resolution: 0 },
      whyHandedOff: [],
      speed: { replied: 0, medianMs: null, p90Ms: null, awaitingFirstReply: 0, closedWithoutReply: 0 },
      actions: {
        byState: { succeeded: 0, failed: 0, unknown: 0, rejected: 0, superseded: 0, stale: 0, in_progress: 0 },
        approvedRuns: 0,
        editedRuns: 0,
      },
      cost: {
        totalMicros: 0,
        perTicketMicros: null,
        perRunMicros: null,
        runsWithModelCalls: 0,
        withdrawnMicros: 0,
        cachedInputShare: 0,
        inputTokenTotal: 0,
      },
      spendIncurredMicros: 0,
      saas: { feeMicros: 990_000, autoResolved: 0, saasMicros: 0, ourMicros: 0 },
    });
    expect(reportMarkdown(after, { heading: "Today", asOf: "So far" })).toBe(
      "# Today\n\nSo far\n\nNo Tickets arrived on this day.\n\nModel spend incurred this day: $0 (every model call made this day, on any Ticket)\n",
    );
  });
});
