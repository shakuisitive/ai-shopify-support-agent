import { describe, expect, it } from "vitest";
import { executeRun, type ExecuteRunDeps } from "../approval/execute-run";
import { cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { snapshotOf } from "../approval/testing/snapshot";
import { useTestDb } from "../db/testing/test-db";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { costForTickets } from "../ledger/runs";
import { untraced } from "../ledger/tracing";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { dayRange } from "./day-range";
import { opsFigures } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
const INBOX = "support@demo-store.test";
// 10:00 on 2026-12-28 in New York.
const T0 = new Date("2026-12-28T15:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const FEE = 990_000;

/** The executor's outside world: the fake store and the connected local Inbox. */
async function executor(): Promise<ExecuteRunDeps> {
  const inbox = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter: inbox, now: at(0) });
  const store = createFakeStore({ now: T0 });
  return {
    db: db(),
    store: { ...store, buildSnapshot: async () => snapshotOf() },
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

/** A customer writes on `thread` and the agent answers on its own; returns the Ticket. */
async function autoResolved(thread: string): Promise<string> {
  const ticketId = await customerWrites(db(), thread, at(0));
  const runId = await runWith(db(), ticketId, () => cannedResult(), at(10));
  await executeRun({ runId, deps: await executor() });
  return ticketId;
}

/** A customer writes on `thread` and the agent plans a refund that waits for the Operator; returns the Ticket. */
async function heldForApproval(thread: string): Promise<string> {
  const ticketId = await customerWrites(db(), thread, at(0));
  await runWith(db(), ticketId, refundResult, at(10));
  return ticketId;
}

const figuresFor = (saasFeeMicros: number | null) =>
  opsFigures({ db: db(), cohort: dayRange("2026-12-28", NEW_YORK), now: at(3600), timeZone: NEW_YORK, saasFeeMicros });

describe("opsFigures: SaaS comparison", () => {
  it("leaves the comparison out when no fee is set", async () => {
    await autoResolved("no-fee");

    expect(await figuresFor(null)).not.toHaveProperty("saas");
  });

  it("puts the auto-resolved Tickets times the fee against the model spend on every Ticket of the day, handed-off ones included", async () => {
    const tickets = [await autoResolved("first"), await autoResolved("second"), await heldForApproval("held")];
    const spend = await costForTickets({ db: db(), ticketIds: tickets });
    expect(spend).toBeGreaterThan(0);

    const figures = await figuresFor(FEE);

    expect(figures.saas).toEqual({ feeMicros: FEE, autoResolved: 2, saasMicros: 2 * FEE, ourMicros: spend });
    expect(figures.saas?.ourMicros).toBe(figures.cost.totalMicros);
  });

  it("compares nothing on a day with no auto-resolved Tickets, while still counting the spend", async () => {
    const ticketId = await heldForApproval("only-held");

    expect((await figuresFor(FEE)).saas).toEqual({
      feeMicros: FEE,
      autoResolved: 0,
      saasMicros: 0,
      ourMicros: await costForTickets({ db: db(), ticketIds: [ticketId] }),
    });
  });
});
