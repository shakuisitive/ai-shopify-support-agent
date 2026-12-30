import { describe, expect, it } from "vitest";
import { needsYouRows, spendLine } from "./queue-health-text";

describe("spendLine", () => {
  it("says there is no limit when no cap is set", () => {
    expect(spendLine({ spentMicros: 12_400, capMicros: null, allowed: true })).toEqual({
      text: "No spending limit set",
      title: "12,400 micro-dollars spent, no cap",
      level: "no_cap",
    });
  });

  it.each([
    { spentMicros: 12_400, capMicros: 1_000_000, text: "$0.0124 of $1.00", level: "under" },
    { spentMicros: 0, capMicros: 1_000_000, text: "$0 of $1.00", level: "under" },
    { spentMicros: 799_999, capMicros: 1_000_000, text: "$0.8000 of $1.00", level: "under" },
    { spentMicros: 800_000, capMicros: 1_000_000, text: "$0.8000 of $1.00", level: "near" },
    { spentMicros: 1_000_000, capMicros: 1_000_000, text: "$1.00 of $1.00", level: "near" },
    { spentMicros: 1_000_001, capMicros: 1_000_000, text: "$1.00 of $1.00", level: "past" },
    { spentMicros: 2_500_000, capMicros: 1_000_000, text: "$2.50 of $1.00", level: "past" },
  ] as const)("$spentMicros of $capMicros reads $text, $level", ({ spentMicros, capMicros, text, level }) => {
    const line = spendLine({ spentMicros, capMicros, allowed: spentMicros <= capMicros });
    expect(line).toMatchObject({ text, level });
  });

  it("gives the exact amounts on hover", () => {
    expect(spendLine({ spentMicros: 386, capMicros: 1_000_000, allowed: true }).title).toBe(
      "386 micro-dollars spent of a 1,000,000 micro-dollar cap",
    );
  });
});

describe("needsYouRows", () => {
  it("names each reason in the Ticket list's words, keeping the order given", () => {
    expect(
      needsYouRows([
        { code: "action_failed", count: 2 },
        { code: "legal_threat", count: 1 },
      ]),
    ).toEqual([
      { code: "action_failed", label: "A change or reply didn't go through", count: "2" },
      { code: "legal_threat", label: "Customer mentions legal action", count: "1" },
    ]);
  });
});
