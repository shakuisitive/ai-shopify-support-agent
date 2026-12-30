import { describe, expect, it } from "vitest";
import { asOfText, reportDayLinks, reportHeading } from "./report-text";

const NEW_YORK = "America/New_York";

describe("reportHeading", () => {
  it.each([
    { date: "2026-12-30", timeZone: NEW_YORK, expected: "Tickets that arrived on Wednesday, December 30, 2026 (America/New York)" },
    { date: "2026-03-08", timeZone: NEW_YORK, expected: "Tickets that arrived on Sunday, March 8, 2026 (America/New York)" },
    { date: "2026-01-01", timeZone: "Pacific/Kiritimati", expected: "Tickets that arrived on Thursday, January 1, 2026 (Pacific/Kiritimati)" },
  ])("names $date with its weekday and the store timezone", ({ date, timeZone, expected }) => {
    expect(reportHeading(date, timeZone)).toBe(expected);
  });
});

describe("asOfText", () => {
  // 21:05 on 2026-12-30 in New York.
  const now = new Date("2026-12-31T02:05:00.000Z");

  it("says today's report is partial, with the store time it was read", () => {
    expect(asOfText({ date: "2026-12-30", now, timeZone: NEW_YORK })).toBe("So far, as of 9:05 PM");
  });

  it("gives a past day's report the date and time it was read", () => {
    expect(asOfText({ date: "2026-12-29", now, timeZone: NEW_YORK })).toBe("As of Dec 30, 9:05 PM");
  });
});

describe("reportDayLinks", () => {
  it("links the day before and the day after a past day", () => {
    expect(reportDayLinks({ date: "2026-12-28", today: "2026-12-30" })).toEqual({
      previous: "/reports/daily?date=2026-12-27",
      next: "/reports/daily?date=2026-12-29",
    });
  });

  it("has no next day on today", () => {
    expect(reportDayLinks({ date: "2026-12-30", today: "2026-12-30" })).toEqual({
      previous: "/reports/daily?date=2026-12-29",
      next: null,
    });
  });

  it("links the day after yesterday as today's report", () => {
    expect(reportDayLinks({ date: "2026-12-29", today: "2026-12-30" }).next).toBe("/reports/daily?date=2026-12-30");
  });
});
