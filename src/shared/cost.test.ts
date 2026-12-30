import { describe, expect, it } from "vitest";
import { costTitle, formatCost, printedCost } from "./cost";

describe("formatCost", () => {
  it.each([
    [0, "$0"],
    [1, "$0.0000010"],
    [4, "$0.0000040"],
    [386, "$0.00039"],
    [9_999, "$0.0100"],
    [10_000, "$0.0100"],
    [12_400, "$0.0124"],
    [999_999, "$1.00"],
    [1_000_000, "$1.00"],
    [1_240_000, "$1.24"],
  ])("prints %i micro-dollars as %s", (micros, text) => {
    expect(formatCost(micros)).toBe(text);
  });

  it.each([
    // Under one cent: rounds half up to two significant digits, staying in the band.
    [994, "$0.00099"],
    [995, "$0.0010"],
    [9_949, "$0.0099"],
    // Rounds up to one cent, so it prints with four decimals.
    [9_950, "$0.0100"],
    // One cent to $1: rounds half up to four decimals, staying in the band.
    [999_949, "$0.9999"],
    // Rounds up to $1, so it prints with two decimals.
    [999_950, "$1.00"],
    // $1 and up: rounds half up to the cent.
    [1_234_999, "$1.23"],
    [1_235_000, "$1.24"],
  ])("rounds %i micro-dollars to %s at the band edges", (micros, text) => {
    expect(formatCost(micros)).toBe(text);
  });

  it("groups thousands of dollars", () => {
    expect(formatCost(1_234_560_000)).toBe("$1,234.56");
  });
});

describe("costTitle", () => {
  it.each([
    [0, "0 micro-dollars"],
    [1, "1 micro-dollar"],
    [386, "386 micro-dollars"],
    [1_234_567, "1,234,567 micro-dollars"],
  ])("gives the exact amount for %i micro-dollars as %s", (micros, text) => {
    expect(costTitle(micros)).toBe(text);
  });
});

describe("printedCost", () => {
  it("pairs the printed cost with its exact amount for the hover title", () => {
    expect(printedCost(386)).toEqual({ text: "$0.00039", title: "386 micro-dollars" });
  });
});
