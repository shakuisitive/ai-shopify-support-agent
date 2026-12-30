import { describe, expect, it } from "vitest";
import { nearestRank } from "./percentile";

describe("nearestRank", () => {
  it.each([
    { values: [], p: 50, expected: null, why: "nothing to rank" },
    { values: [], p: 90, expected: null, why: "nothing to rank" },
    { values: [7], p: 50, expected: 7, why: "one value is every percentile" },
    { values: [7], p: 90, expected: 7, why: "one value is every percentile" },
    { values: [3, 9], p: 50, expected: 3, why: "two values: the median is the lower one" },
    { values: [3, 9], p: 90, expected: 9, why: "two values: the p90 is the higher one" },
    { values: [5, 1, 3], p: 50, expected: 3, why: "an odd count: the middle value, whatever the input order" },
    { values: [5, 1, 3], p: 90, expected: 5, why: "an odd count: the top value" },
    { values: [4, 2, 8, 6], p: 50, expected: 4, why: "an even count: the lower middle value, never an average" },
    { values: [4, 2, 8, 6], p: 90, expected: 8, why: "an even count: the top value" },
    { values: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100], p: 90, expected: 90, why: "ten values: the ninth" },
    { values: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110], p: 90, expected: 100, why: "eleven values: rank 9.9 rounds up to the tenth" },
  ])("p$p of $values is $expected: $why", ({ values, p, expected }) => {
    expect(nearestRank(values, p)).toBe(expected);
  });

  it("leaves the values it is given in their order", () => {
    const values = [5, 1, 3];
    nearestRank(values, 50);
    expect(values).toEqual([5, 1, 3]);
  });
});
