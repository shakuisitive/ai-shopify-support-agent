import { describe, expect, it } from "vitest";
import type { SaasComparison } from "./figures";
import { SAAS_LABELS, saasBlock } from "./saas-text";

const FEE = 990_000;
const comparison = (autoResolved: number, ourMicros: number, feeMicros = FEE): SaasComparison => ({
  feeMicros,
  autoResolved,
  saasMicros: autoResolved * feeMicros,
  ourMicros,
});

describe("saasBlock", () => {
  it("labels the fee as an assumption from config and our side as model spend only, naming no vendor", () => {
    expect(SAAS_LABELS.fee).toBe("assumed fee, set in config");
    expect(SAAS_LABELS.oursNote).toBe("model spend only; hosting not included");
  });

  it("prints both sides with the shared cost formatter and says what the SaaS side multiplies", () => {
    const block = saasBlock(comparison(3, 1_200));

    expect(block).toMatchObject({
      kind: "compared",
      saas: { text: "$2.97", title: "2,970,000 micro-dollars" },
      saasBase: "3 auto-resolved Tickets × $0.99",
      ours: { text: "$0.0012", title: "1,200 micro-dollars" },
    });
    expect(saasBlock(comparison(1, 1_200))).toMatchObject({ saasBase: "1 auto-resolved Ticket × $0.99" });
  });

  it.each([
    // A whole number of cents reads as it was typed, in dollars and cents.
    [990_000, "$0.99"],
    [2_000_000, "$2.00"],
    [10_000, "$0.01"],
    [1_250_000_000, "$1,250.00"],
    // Anything finer keeps the shared cost rule, so no digit the setting holds is dropped.
    [995_000, "$0.9950"],
    [1_234, "$0.0012"],
    [0, "$0"],
  ])("prints a fee of %i micro-dollars as %s, with the exact micro-dollars on hover", (feeMicros, text) => {
    expect(saasBlock(comparison(1, 1_200, feeMicros))).toMatchObject({ saasBase: `1 auto-resolved Ticket × ${text}` });
    expect(saasBlock(comparison(0, 1_200, feeMicros))).toMatchObject({
      fee: { text, title: `${feeMicros.toLocaleString("en-US")} micro-dollars` },
    });
  });

  it.each([
    // Whole times, rounded down so the gap is never overstated.
    [comparison(3, 1_200), "The model cost 2,475 times less."],
    [comparison(1, 400_000), "The model cost 2 times less."],
    // Under twice as cheap, "times less" says little, so it says by how much.
    [comparison(1, 600_000), "The model cost $0.3900 less."],
    [comparison(1, 0), "The model cost $0.9900 less."],
    [comparison(1, FEE), "The model cost the same."],
    [comparison(1, 1_500_000), "The model cost $0.5100 more."],
    [comparison(2, 1_000, 0), "The model cost $0.0010 more."],
  ])("states the difference plainly for %j", (saas, difference) => {
    expect(saasBlock(saas)).toMatchObject({ kind: "compared", difference });
  });

  it("says there is nothing to compare when no Ticket was auto-resolved, rather than $0 against $0", () => {
    expect(saasBlock(comparison(0, 1_200))).toEqual({
      kind: "nothing_to_compare",
      fee: { text: "$0.99", title: "990,000 micro-dollars" },
      message: "No Ticket was auto-resolved, so a fee per auto-resolved Ticket would have charged nothing to compare against.",
    });
  });
});
