import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { actions } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { decideRun } from "./decide-run";
import { oldestAwaitingApproval, unknownActionCount } from "./queue-actions";
import { anOperator, customerWrites, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { changeEndedIn } from "./testing/unclear-change";

const db = useTestDb();
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

describe("unknownActionCount", () => {
  it("is zero with no Actions", async () => {
    expect(await unknownActionCount({ db: db() })).toBe(0);
  });

  it("counts every Action whose outcome isn't known, and nothing else", async () => {
    await changeEndedIn(db(), "unknown", at(0));
    await changeEndedIn(db(), "unknown", at(1));
    await changeEndedIn(db(), "failed", at(2));
    await changeEndedIn(db(), "succeeded", at(3));

    expect(await unknownActionCount({ db: db() })).toBe(2);
  });
});

describe("oldestAwaitingApproval", () => {
  it("is null when no plan waits", async () => {
    await changeEndedIn(db(), "unknown", at(0));
    expect(await oldestAwaitingApproval({ db: db() })).toBeNull();
  });

  it("is when the longest-waiting plan was made, leaving out plans already decided", async () => {
    // Planned at minute 10, then approved: no longer waiting.
    const decided = await runWith(db(), await customerWrites(db(), "oldest-1", at(9)), refundResult, at(10));
    const olive = await anOperator(db());
    const approved = await decideRun({
      db: db(),
      runId: decided,
      operatorId: olive.operatorId,
      decision: { kind: "approve" },
      now: at(11),
      jobs: recordingJobs().jobs,
    });
    expect(approved.ok).toBe(true);
    // Two plans still waiting, made at about minute 20 and minute 40.
    await runWith(db(), await customerWrites(db(), "oldest-2", at(39)), refundResult, at(40));
    await runWith(db(), await customerWrites(db(), "oldest-3", at(19)), refundResult, at(20));

    const oldest = await oldestAwaitingApproval({ db: db() });
    expect(oldest).not.toBeNull();
    expect(oldest!.getTime()).toBeGreaterThanOrEqual(at(20).getTime());
    expect(oldest!.getTime()).toBeLessThan(at(21).getTime());
  });

  it("counts from when the plan was made, even if its Actions are updated while they wait", async () => {
    const early = await runWith(db(), await customerWrites(db(), "touched-1", at(19)), refundResult, at(20));
    await runWith(db(), await customerWrites(db(), "touched-2", at(39)), refundResult, at(40));
    // Something touches the earlier plan's Actions at minute 60 without deciding them.
    await db().update(actions).set({ stateChangedAt: at(60) }).where(eq(actions.runId, early));

    const oldest = await oldestAwaitingApproval({ db: db() });
    expect(oldest).not.toBeNull();
    expect(oldest!.getTime()).toBeGreaterThanOrEqual(at(20).getTime());
    expect(oldest!.getTime()).toBeLessThan(at(21).getTime());
  });
});
