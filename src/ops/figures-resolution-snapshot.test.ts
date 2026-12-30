import { beforeEach, describe, expect, it, vi } from "vitest";
import { customerWrites } from "../approval/testing/canned-runs";
import { useTestDb } from "../db/testing/test-db";
import { transitionTicketStatus } from "../inbox/status";
import { dayRange } from "./day-range";
import { opsFigures } from "./figures";

/** Runs once, right after the report has read which Tickets arrived on the day. */
let afterCohortRead: (() => Promise<void>) | null = null;

vi.mock("../inbox/cohort", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../inbox/cohort")>();
  const wrap =
    <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const rows = await read(...args);
      const hook = afterCohortRead;
      afterCohortRead = null;
      if (hook) await hook();
      return rows;
    };
  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) =>
      [name, name.startsWith("ticket") && typeof value === "function" ? wrap(value as (...a: unknown[]) => Promise<unknown>) : value],
    ),
  );
});

const db = useTestDb();
const NEW_YORK = "America/New_York";
// 10:00 on 2026-12-27 in New York.
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

beforeEach(() => {
  afterCohortRead = null;
});

describe("opsFigures: Resolution while Tickets move", () => {
  it("places a Ticket by the status its Resolution was read with, so one reopened mid-report counts as Still open", async () => {
    const ticketId = await customerWrites(db(), "reopened", at(0));
    await transitionTicketStatus({ db: db(), ticketId, from: "processing", to: "closed", actor: { by: "sweep" }, now: at(5) });
    // The customer writes again just after the report has listed the day's Tickets.
    afterCohortRead = async () => {
      await transitionTicketStatus({ db: db(), ticketId, from: "closed", to: "processing", actor: { by: "ingestion" }, now: at(20) });
    };

    const { volume, resolution } = await opsFigures({
      db: db(),
      cohort: dayRange("2026-12-27", NEW_YORK),
      now: at(3600),
      timeZone: NEW_YORK,
      saasFeeMicros: null,
    });

    expect(resolution).toMatchObject({ still_open: 1, no_resolution: 0 });
    expect(Object.values(resolution).reduce((a, b) => a + b, 0)).toBe(volume.tickets);
  });
});
