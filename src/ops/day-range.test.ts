import { describe, expect, it } from "vitest";
import { dayRange, parseReportDate, shiftDay } from "./day-range";

const NEW_YORK = "America/New_York";
const HOUR_MS = 3_600_000;

describe("dayRange", () => {
  it.each([
    { date: "2026-12-30", from: "2026-12-30T05:00:00.000Z", to: "2026-12-31T05:00:00.000Z", hours: 24 },
    { date: "2026-07-04", from: "2026-07-04T04:00:00.000Z", to: "2026-07-05T04:00:00.000Z", hours: 24 },
    { date: "2026-03-08", from: "2026-03-08T05:00:00.000Z", to: "2026-03-09T04:00:00.000Z", hours: 23 },
    { date: "2026-11-01", from: "2026-11-01T04:00:00.000Z", to: "2026-11-02T05:00:00.000Z", hours: 25 },
  ])("runs from the start of $date in New York to the start of the next day ($hours h)", ({ date, from, to, hours }) => {
    const range = dayRange(date, NEW_YORK);
    expect(range.from.toISOString()).toBe(from);
    expect(range.to.toISOString()).toBe(to);
    expect((range.to.getTime() - range.from.getTime()) / HOUR_MS).toBe(hours);
  });

  it("follows the given timezone", () => {
    const range = dayRange("2026-12-30", "Asia/Tokyo");
    expect(range.from.toISOString()).toBe("2026-12-29T15:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-12-30T15:00:00.000Z");
  });
});

describe("parseReportDate", () => {
  // 21:30 on 2026-12-30 in New York, already 2026-12-31 in UTC.
  const now = new Date("2026-12-31T02:30:00.000Z");

  it.each([
    { param: undefined, expected: "2026-12-30", why: "no date means today in the store timezone" },
    { param: "", expected: "2026-12-30", why: "an empty date input means today" },
    { param: "2026-12-30", expected: "2026-12-30", why: "today" },
    { param: "2026-12-29", expected: "2026-12-29", why: "yesterday" },
    { param: "2024-02-29", expected: "2024-02-29", why: "a past leap day" },
  ])("accepts $param: $why", ({ param, expected }) => {
    expect(parseReportDate(param, now, NEW_YORK)).toBe(expected);
  });

  it.each([
    { param: "2026-12-31", why: "tomorrow in the store timezone, though today in UTC" },
    { param: "2027-01-15", why: "a future day" },
    { param: "2026-13-01", why: "no such month" },
    { param: "2026-02-30", why: "no such day" },
    { param: "2026-1-5", why: "not zero-padded" },
    { param: "30/12/2026", why: "another format" },
    { param: "2026-12-30T00:00", why: "a date and time" },
    { param: " 2026-12-30", why: "surrounding space" },
    { param: "+002026-12-30", why: "an extended year" },
    { param: "yesterday", why: "a word" },
    { param: ["2026-12-29", "2026-12-28"], why: "the parameter given twice" },
  ])("refuses $param: $why", ({ param }) => {
    expect(parseReportDate(param, now, NEW_YORK)).toBeNull();
  });
});

describe("shiftDay", () => {
  it.each([
    { date: "2026-12-31", days: 1, expected: "2027-01-01" },
    { date: "2026-03-01", days: -1, expected: "2026-02-28" },
    { date: "2026-03-08", days: 1, expected: "2026-03-09" },
  ])("moves $date by $days day to $expected", ({ date, days, expected }) => {
    expect(shiftDay(date, days)).toBe(expected);
  });
});
