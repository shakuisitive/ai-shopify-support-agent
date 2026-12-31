import { describe, expect, it } from "vitest";
import { decideRun } from "../approval/decide-run";
import { anOperator, cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { recordingJobs } from "../approval/testing/recording-jobs";
import { useTestDb } from "../db/testing/test-db";
import { resetTicketData } from "../inbox/reset";
import { closeTicket, transitionTicketStatus } from "../inbox/status";
import { barDays, dayRange, presetRange, type RangePreset } from "./day-range";
import { opsFigures, type ResolutionRow } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
// Noon on 2026-03-10 in New York, two days after the clocks went forward on 2026-03-08.
const NOW = new Date("2026-03-10T16:00:00.000Z");
const storeTime = (iso: string) => new Date(Temporal.PlainDateTime.from(iso).toZonedDateTime(NEW_YORK).epochMilliseconds);

const none: Record<ResolutionRow, number> = {
  auto_resolved: 0,
  approved: 0,
  edited: 0,
  operator_handled: 0,
  still_open: 0,
  no_resolution: 0,
};

const rangeFigures = (preset: RangePreset) =>
  opsFigures({
    db: db(),
    cohort: presetRange(preset, NOW, NEW_YORK),
    now: NOW,
    timeZone: NEW_YORK,
    saasFeeMicros: null,
    barDays: barDays(preset, NOW, NEW_YORK),
  });

/** A customer writes at `when` (store time) and the agent hands the Ticket to the Operator. */
const openTicket = async (thread: string, when: string) => {
  const ticketId = await customerWrites(db(), thread, storeTime(when));
  const runId = await runWith(db(), ticketId, refundResult, new Date(storeTime(when).getTime() + 60_000));
  return { ticketId, runId };
};

/**
 * Tickets around the spring-forward day: two on 2026-03-08 (the 23-hour day), one 30 minutes into
 * 2026-03-09, which 24 hours from the start of the 8th would wrongly count on the 8th, an Operator-
 * handled one and one closed with nothing on the 5th, one today, one the minute before the 7 days
 * and one long before every bar. The 4th, 6th and 7th have none.
 */
async function history() {
  await openTicket("spring-early", "2026-03-08T00:30");
  await openTicket("spring-late", "2026-03-08T23:30");
  await openTicket("after-spring", "2026-03-09T00:30");

  const handled = await openTicket("handled", "2026-03-05T10:00");
  const operator = await anOperator(db());
  const rejected = await decideRun({
    db: db(),
    runId: handled.runId,
    operatorId: operator.operatorId,
    decision: { kind: "reject", reason: "will_reply_myself" },
    now: storeTime("2026-03-05T10:05"),
    jobs: recordingJobs().jobs,
  });
  if (!rejected.ok) throw new Error(`decision refused: ${rejected.why}`);
  await closeTicket({ db: db(), ticketId: handled.ticketId, from: "needs_operator", operatorId: operator.operatorId, now: storeTime("2026-03-05T10:10") });

  const nothing = await customerWrites(db(), "nothing", storeTime("2026-03-05T11:00"));
  await transitionTicketStatus({ db: db(), ticketId: nothing, from: "processing", to: "closed", actor: { by: "sweep" }, now: storeTime("2026-03-05T11:05") });

  await openTicket("today", "2026-03-10T09:00");
  await openTicket("before-7d", "2026-03-03T23:59");
  await runWith(db(), await customerWrites(db(), "long-ago", storeTime("2025-06-01T12:00")), () => cannedResult(), storeTime("2025-06-01T12:01"));
}

describe("opsFigures: Resolutions per day", () => {
  it("counts each Ticket on its store-time creation day, every day of the range present, empty days included", async () => {
    await history();
    const { perDay, volume } = await rangeFigures("7d");

    expect(perDay).toEqual([
      { date: "2026-03-04", resolution: none },
      { date: "2026-03-05", resolution: { ...none, operator_handled: 1, no_resolution: 1 } },
      { date: "2026-03-06", resolution: none },
      { date: "2026-03-07", resolution: none },
      { date: "2026-03-08", resolution: { ...none, still_open: 2 } },
      { date: "2026-03-09", resolution: { ...none, still_open: 1 } },
      { date: "2026-03-10", resolution: { ...none, still_open: 1 } },
    ]);
    const barTickets = perDay!.reduce((sum, day) => sum + Object.values(day.resolution).reduce((a, b) => a + b, 0), 0);
    expect(barTickets).toBe(volume.tickets);
  });

  it("gives each day the same Resolution counts as that day's report", async () => {
    await history();
    const { perDay } = await rangeFigures("7d");
    for (const day of perDay!) {
      const report = await opsFigures({ db: db(), cohort: dayRange(day.date, NEW_YORK), now: NOW, timeZone: NEW_YORK, saasFeeMicros: null });
      expect(day.resolution, day.date).toEqual(report.resolution);
    }
  });

  it("draws All time's last 90 days only, while its six blocks still cover every Ticket", async () => {
    await history();
    const { perDay, volume, resolution } = await rangeFigures("all");

    expect(perDay).toHaveLength(90);
    expect(perDay![0]!.date).toBe("2025-12-11");
    expect(perDay!.at(-1)!.date).toBe("2026-03-10");
    const barTickets = perDay!.reduce((sum, day) => sum + Object.values(day.resolution).reduce((a, b) => a + b, 0), 0);
    expect(barTickets).toBe(7);
    expect(volume.tickets).toBe(8);
    expect(Object.values(resolution).reduce((a, b) => a + b, 0)).toBe(8);
  });

  it("leaves the series out when no days are asked for, as the daily report asks", async () => {
    await history();
    const report = await opsFigures({ db: db(), cohort: dayRange("2026-03-08", NEW_YORK), now: NOW, timeZone: NEW_YORK, saasFeeMicros: null });
    expect(report).not.toHaveProperty("perDay");
  });

  it("is every day empty after the Ticket data is reset", async () => {
    await history();
    await resetTicketData({ db: db(), adapter: null, now: NOW });
    const { perDay } = await rangeFigures("30d");
    expect(perDay).toHaveLength(30);
    expect(perDay!.every((day) => Object.values(day.resolution).every((n) => n === 0))).toBe(true);
  });
});
