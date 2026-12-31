import { describe, expect, it } from "vitest";
import type { ResolutionRow } from "./figures";
import { barSegments, resolutionChart } from "./resolution-bar";

const counts = (some: Partial<Record<ResolutionRow, number>>): Record<ResolutionRow, number> => ({
  auto_resolved: 0,
  approved: 0,
  edited: 0,
  operator_handled: 0,
  still_open: 0,
  no_resolution: 0,
  ...some,
});

describe("barSegments", () => {
  it.each([
    { why: "an empty day has no segments", day: counts({}), tallest: 4, expected: [] },
    { why: "an empty range draws nothing", day: counts({}), tallest: 0, expected: [] },
    {
      why: "one Ticket on the tallest day fills the bar",
      day: counts({ approved: 1 }),
      tallest: 1,
      expected: [{ row: "approved", count: 1, heightPercent: 100 }],
    },
    {
      why: "a small day beside a tall one is drawn to the tall one's scale",
      day: counts({ auto_resolved: 1, still_open: 1 }),
      tallest: 8,
      expected: [
        { row: "auto_resolved", count: 1, heightPercent: 12.5 },
        { row: "still_open", count: 1, heightPercent: 12.5 },
      ],
    },
    {
      why: "the tall day stacks in the report's row order, bottom first, and fills the bar",
      day: counts({ still_open: 1, operator_handled: 2, edited: 1, approved: 1, auto_resolved: 3 }),
      tallest: 8,
      expected: [
        { row: "auto_resolved", count: 3, heightPercent: 37.5 },
        { row: "approved", count: 1, heightPercent: 12.5 },
        { row: "edited", count: 1, heightPercent: 12.5 },
        { row: "operator_handled", count: 2, heightPercent: 25 },
        { row: "still_open", count: 1, heightPercent: 12.5 },
      ],
    },
    {
      why: "No Resolution gets a segment only when it isn't zero",
      day: counts({ auto_resolved: 3, no_resolution: 1 }),
      tallest: 4,
      expected: [
        { row: "auto_resolved", count: 3, heightPercent: 75 },
        { row: "no_resolution", count: 1, heightPercent: 25 },
      ],
    },
  ] as const)("$why", ({ day, tallest, expected }) => {
    expect(barSegments(day, tallest)).toEqual(expected);
  });
});

describe("resolutionChart", () => {
  const week = [
    { date: "2026-03-04", resolution: counts({}) },
    { date: "2026-03-05", resolution: counts({ operator_handled: 1, no_resolution: 1 }) },
    { date: "2026-03-08", resolution: counts({ auto_resolved: 1, still_open: 3 }) },
    { date: "2026-03-10", resolution: counts({ approved: 1 }) },
  ];

  it("draws a bar per day to the tallest day's scale, each linking to that day's report with its counts as the title", () => {
    const { bars } = resolutionChart(week, "7d");
    expect(bars.map(({ date, href, title }) => ({ date, href, title }))).toEqual([
      { date: "2026-03-04", href: "/reports/daily?date=2026-03-04", title: "Wednesday, March 4, 2026: 0 Tickets" },
      {
        date: "2026-03-05",
        href: "/reports/daily?date=2026-03-05",
        title: "Thursday, March 5, 2026: 2 Tickets · 1 Operator-handled · 1 No Resolution",
      },
      {
        date: "2026-03-08",
        href: "/reports/daily?date=2026-03-08",
        title: "Sunday, March 8, 2026: 4 Tickets · 1 Auto-resolved · 3 Still open",
      },
      { date: "2026-03-10", href: "/reports/daily?date=2026-03-10", title: "Tuesday, March 10, 2026: 1 Ticket · 1 Approved" },
    ]);
    expect(bars[1]!.segments).toEqual([
      { row: "operator_handled", count: 1, heightPercent: 25 },
      { row: "no_resolution", count: 1, heightPercent: 25 },
    ]);
    expect(bars[2]!.segments.reduce((sum, s) => sum + s.heightPercent, 0)).toBe(100);
  });

  it("totals every row for the legend, No Resolution only when it isn't zero", () => {
    expect(resolutionChart(week, "7d").legend).toEqual([
      { row: "auto_resolved", label: "Auto-resolved", count: 1 },
      { row: "approved", label: "Approved", count: 1 },
      { row: "edited", label: "Edited", count: 0 },
      { row: "operator_handled", label: "Operator-handled", count: 1 },
      { row: "still_open", label: "Still open", count: 3 },
      { row: "no_resolution", label: "No Resolution", count: 1 },
    ]);
    expect(resolutionChart([week[0]!, week[3]!], "7d").legend.map((entry) => entry.row)).not.toContain("no_resolution");
  });

  it("names the first and last day under the bars", () => {
    expect(resolutionChart(week, "7d")).toMatchObject({ firstDay: "Mar 4", lastDay: "Mar 10" });
    expect(resolutionChart([week[3]!], "today")).toMatchObject({ firstDay: "Mar 10", lastDay: null });
  });

  it("says All time draws only the last 90 days, and says nothing for the other ranges", () => {
    expect(resolutionChart(week, "all").note).toBe("The bars and their counts cover the last 90 days only; the blocks below cover every Ticket.");
    expect(resolutionChart(week, "30d").note).toBeNull();
  });
});
