import { describe, expect, it } from "vitest";
import { barDays, dayOf, dayRange, parseReportDate, presetRange, shiftDay } from "./day-range";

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

describe("presetRange", () => {
  // 21:30 on 2026-12-30 in New York, already 2026-12-31 in UTC.
  const lateEvening = new Date("2026-12-31T02:30:00.000Z");
  // Noon on 2026-03-10 in New York, two days after the clocks went forward.
  const afterSpringForward = new Date("2026-03-10T16:00:00.000Z");
  // Noon on 2026-11-05 in New York, four days after the clocks went back.
  const afterFallBack = new Date("2026-11-05T17:00:00.000Z");
  // Noon on 2026-03-08 in New York, the day the clocks went forward.
  const springForwardDay = new Date("2026-03-08T16:00:00.000Z");

  it.each([
    { preset: "today", now: lateEvening, from: "2026-12-30T05:00:00.000Z", to: "2026-12-31T05:00:00.000Z", hours: 24 },
    { preset: "7d", now: lateEvening, from: "2026-12-24T05:00:00.000Z", to: "2026-12-31T05:00:00.000Z", hours: 168 },
    { preset: "30d", now: lateEvening, from: "2026-12-01T05:00:00.000Z", to: "2026-12-31T05:00:00.000Z", hours: 720 },
    { preset: "today", now: springForwardDay, from: "2026-03-08T05:00:00.000Z", to: "2026-03-09T04:00:00.000Z", hours: 23 },
    { preset: "7d", now: afterSpringForward, from: "2026-03-04T05:00:00.000Z", to: "2026-03-11T04:00:00.000Z", hours: 167 },
    { preset: "30d", now: afterFallBack, from: "2026-10-07T04:00:00.000Z", to: "2026-11-06T05:00:00.000Z", hours: 721 },
  ] as const)("$preset ending $to runs $hours h, from the start of its first day to the start of tomorrow", ({ preset, now, from, to, hours }) => {
    const range = presetRange(preset, now, NEW_YORK);
    expect(range.from?.toISOString()).toBe(from);
    expect(range.to.toISOString()).toBe(to);
    expect((range.to.getTime() - (range.from?.getTime() ?? Number.NaN)) / HOUR_MS).toBe(hours);
  });

  it("makes Today the same range as today's report", () => {
    expect(presetRange("today", lateEvening, NEW_YORK)).toEqual(dayRange("2026-12-30", NEW_YORK));
  });

  it("gives All time no lower bound, ending at the start of tomorrow", () => {
    expect(presetRange("all", lateEvening, NEW_YORK)).toEqual({ to: new Date("2026-12-31T05:00:00.000Z") });
  });

  it("follows the given timezone", () => {
    const range = presetRange("7d", lateEvening, "Asia/Tokyo");
    expect(range.from?.toISOString()).toBe("2026-12-24T15:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-12-31T15:00:00.000Z");
  });
});

describe("barDays", () => {
  // 21:30 on 2026-12-30 in New York, already 2026-12-31 in UTC.
  const lateEvening = new Date("2026-12-31T02:30:00.000Z");
  // Noon on 2026-03-10 in New York, two days after the clocks went forward.
  const afterSpringForward = new Date("2026-03-10T16:00:00.000Z");

  it.each([
    { preset: "today", now: lateEvening, length: 1, first: "2026-12-30", last: "2026-12-30" },
    { preset: "7d", now: lateEvening, length: 7, first: "2026-12-24", last: "2026-12-30" },
    { preset: "30d", now: lateEvening, length: 30, first: "2026-12-01", last: "2026-12-30" },
    { preset: "all", now: lateEvening, length: 90, first: "2026-10-02", last: "2026-12-30" },
    { preset: "7d", now: afterSpringForward, length: 7, first: "2026-03-04", last: "2026-03-10" },
  ] as const)("gives $preset ending $last $length store-time days, oldest first", ({ preset, now, length, first, last }) => {
    const days = barDays(preset, now, NEW_YORK);
    expect(days).toHaveLength(length);
    expect(days[0]).toBe(first);
    expect(days.at(-1)).toBe(last);
  });

  it("lists every calendar day once, the clocks' change day included", () => {
    expect(barDays("7d", new Date("2026-03-10T16:00:00.000Z"), NEW_YORK)).toEqual([
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
      "2026-03-10",
    ]);
  });

  it("follows the given timezone", () => {
    expect(barDays("today", lateEvening, "Asia/Tokyo")).toEqual(["2026-12-31"]);
  });
});

describe("dayOf", () => {
  it.each([
    { at: "2026-11-01T04:30:00.000Z", expected: "2026-11-01", why: "half an hour into the fall-back day" },
    { at: "2026-11-02T04:30:00.000Z", expected: "2026-11-01", why: "23:30 on the 25-hour fall-back day" },
    { at: "2026-03-09T04:30:00.000Z", expected: "2026-03-09", why: "half an hour after the 23-hour spring-forward day" },
    { at: "2026-12-31T02:30:00.000Z", expected: "2026-12-30", why: "late evening, already the next day in UTC" },
  ])("puts $at on $expected in New York: $why", ({ at, expected }) => {
    expect(dayOf(new Date(at), NEW_YORK)).toBe(expected);
  });
});
