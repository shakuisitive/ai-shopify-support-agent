import { describe, expect, it } from "vitest";
import { dashboardHref, parseRangePreset, rangeButtons, rangeHeading, rangeSpendPeriod } from "./range-text";
import { spendIncurredText } from "./report-text";

const NEW_YORK = "America/New_York";
// 21:30 on 2026-12-30 in New York, already 2026-12-31 in UTC.
const now = new Date("2026-12-31T02:30:00.000Z");

describe("parseRangePreset", () => {
  it.each([
    { param: "today", expected: "today" },
    { param: "7d", expected: "7d" },
    { param: "30d", expected: "30d" },
    { param: "all", expected: "all" },
  ])("reads $param", ({ param, expected }) => {
    expect(parseRangePreset(param)).toBe(expected);
  });

  it.each([
    { param: undefined, why: "no range given" },
    { param: "", why: "an empty value" },
    { param: "90d", why: "a range there is no button for" },
    { param: "ALL", why: "another spelling" },
    { param: "toString", why: "a name every object has" },
    { param: ["today", "all"], why: "the parameter given twice" },
  ])("falls back to 7 days for $param: $why", ({ param }) => {
    expect(parseRangePreset(param)).toBe("7d");
  });
});

describe("rangeButtons", () => {
  it("lists the four ranges in order, each with its own address, marking the one shown", () => {
    expect(rangeButtons("30d")).toEqual([
      { preset: "today", label: "Today", href: "/dashboard?range=today", active: false },
      { preset: "7d", label: "7 days", href: "/dashboard?range=7d", active: false },
      { preset: "30d", label: "30 days", href: "/dashboard?range=30d", active: true },
      { preset: "all", label: "All time", href: "/dashboard?range=all", active: false },
    ]);
  });

  it("builds each range's address", () => {
    expect(dashboardHref("all")).toBe("/dashboard?range=all");
  });
});

describe("rangeHeading", () => {
  it.each([
    { preset: "today", expected: "Tickets that arrived today, Wednesday, December 30, 2026 (America/New York)" },
    { preset: "7d", expected: "Tickets that arrived in the last 7 days, December 24 to 30, 2026 (America/New York)" },
    { preset: "30d", expected: "Tickets that arrived in the last 30 days, December 1 to 30, 2026 (America/New York)" },
    { preset: "all", expected: "Every Ticket, whenever it arrived, up to today (America/New York)" },
  ] as const)("states the cohort rule for $preset", ({ preset, expected }) => {
    expect(rangeHeading(preset, now, NEW_YORK)).toBe(expected);
  });

  it("names both months and both years when the range crosses them", () => {
    expect(rangeHeading("7d", new Date("2027-01-02T17:00:00.000Z"), NEW_YORK)).toBe(
      "Tickets that arrived in the last 7 days, December 27, 2026 to January 2, 2027 (America/New York)",
    );
    expect(rangeHeading("30d", new Date("2026-11-05T17:00:00.000Z"), NEW_YORK)).toBe(
      "Tickets that arrived in the last 30 days, October 7 to November 5, 2026 (America/New York)",
    );
  });
});

describe("rangeSpendPeriod", () => {
  it.each([
    { preset: "today", label: "Model spend incurred today", note: "every model call made today, on any Ticket" },
    { preset: "7d", label: "Model spend incurred in these 7 days", note: "every model call made in these 7 days, on any Ticket" },
    { preset: "30d", label: "Model spend incurred in these 30 days", note: "every model call made in these 30 days, on any Ticket" },
    { preset: "all", label: "Model spend incurred so far", note: "every model call made so far, on any Ticket" },
  ] as const)("says which calls the $preset line counts", ({ preset, label, note }) => {
    expect(spendIncurredText(rangeSpendPeriod(preset))).toEqual({ label, note });
  });
});
