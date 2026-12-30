import { describe, expect, it } from "vitest";
import { costBlock } from "./cost-text";
import type { CostFigures } from "./figures";

const cost = (over: Partial<CostFigures> = {}): CostFigures => ({
  totalMicros: 0,
  perTicketMicros: null,
  perRunMicros: null,
  runsWithModelCalls: 0,
  withdrawnMicros: 0,
  cachedInputShare: 0,
  inputTokenTotal: 0,
  ...over,
});

describe("costBlock", () => {
  it("prints every amount with the shared cost formatter and its exact micro-dollars for the hover", () => {
    const block = costBlock(
      cost({ totalMicros: 12_400, perTicketMicros: 3_100, perRunMicros: 386, runsWithModelCalls: 32, withdrawnMicros: 1_200_000 }),
    );

    expect(block.total).toEqual({ text: "$0.0124", title: "12,400 micro-dollars" });
    expect(block.perTicket).toEqual({ text: "$0.0031", title: "3,100 micro-dollars" });
    expect(block.perRun).toEqual({ text: "$0.00039", title: "386 micro-dollars" });
    expect(block.withdrawn).toEqual({ text: "$1.20", title: "1,200,000 micro-dollars" });
  });

  it("labels the spend on withdrawn plans as waste", () => {
    expect(costBlock(cost()).withdrawnLabel).toBe("Spent on withdrawn plans (waste)");
  });

  it("says how many Runs the per-Run mean is over", () => {
    expect(costBlock(cost({ perRunMicros: 386, runsWithModelCalls: 1 })).perRunBase).toBe("over 1 Run that called the model");
    expect(costBlock(cost({ perRunMicros: 386, runsWithModelCalls: 1_200 })).perRunBase).toBe("over 1,200 Runs that called the model");
    expect(costBlock(cost()).perRunBase).toBe("no Run called the model");
  });

  it("has no mean when there is nothing to divide by", () => {
    const block = costBlock(cost());

    expect(block.perTicket).toBeNull();
    expect(block.perRun).toBeNull();
    expect(block.total).toEqual({ text: "$0", title: "0 micro-dollars" });
  });

  it("gives the cached share of input as a whole percentage with the tokens it is over", () => {
    const block = costBlock(cost({ cachedInputShare: 0.25, inputTokenTotal: 12_000 }));

    expect(block.cachedShare).toBe("25%");
    expect(block.cachedBase).toBe("of 12,000 input tokens");
    expect(costBlock(cost({ cachedInputShare: 1, inputTokenTotal: 1 })).cachedBase).toBe("of 1 input token");
  });

  it("shows no cached share when the Tickets used no input tokens", () => {
    const block = costBlock(cost());

    expect(block.cachedShare).toBe("—");
    expect(block.cachedBase).toBe("no input tokens");
  });
});
