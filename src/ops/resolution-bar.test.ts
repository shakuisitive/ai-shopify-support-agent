import { describe, expect, it } from "vitest";
import type { ResolutionRow } from "./figures";
import { barSegments } from "./resolution-bar";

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
