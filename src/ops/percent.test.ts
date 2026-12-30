import { describe, expect, it } from "vitest";
import { percentText } from "./percent";

describe("percentText", () => {
  it.each([
    { part: 0, base: 0, expected: "—", why: "nothing to divide by" },
    { part: 0, base: 4, expected: "0%", why: "none of them" },
    { part: 4, base: 4, expected: "100%", why: "all of them" },
    { part: 1, base: 3, expected: "33%", why: "rounded down to a whole number" },
    { part: 2, base: 3, expected: "67%", why: "rounded up to a whole number" },
    { part: 1, base: 8, expected: "13%", why: "a half rounds up" },
    { part: 1, base: 1000, expected: "0%", why: "under half a percent" },
    { part: 7, base: 20, expected: "35%", why: "an exact share" },
  ])("$part of $base is $expected: $why", ({ part, base, expected }) => {
    expect(percentText(part, base)).toBe(expected);
  });
});
