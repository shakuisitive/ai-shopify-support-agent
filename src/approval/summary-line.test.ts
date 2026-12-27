import { describe, expect, it } from "vitest";
import type { Extracted } from "../agent/result";
import { summaryLine, type SummaryRun } from "./summary-line";
import { snapshotOf } from "./testing/snapshot";

const noneExtracted: Extracted = { orderNumbers: [], lineItems: [], newAddress: null };

function run(over: Partial<SummaryRun>): SummaryRun {
  return { intents: ["order_status"], confidence: 0.94, extracted: noneExtracted, snapshot: snapshotOf(), outcome: "completed", ...over };
}

const halifaxToToronto: Extracted = {
  orderNumbers: ["#5002"],
  lineItems: [],
  newAddress: { line1: "8 King Street", line2: null, city: "Toronto", provinceCode: "ON", postcode: "M5H 1A1", countryCode: "CA" },
};

describe("summaryLine", () => {
  it.each<[string, Partial<SummaryRun>, string]>([
    [
      "a refund with its items and quantities",
      {
        intents: ["refund_request"],
        extracted: { orderNumbers: ["5002"], lineItems: [{ title: "Ceramic Mug", quantity: 2 }], newAddress: null },
      },
      "Customer wants: refund for 2 × Ceramic Mug on order #5002 (confidence 0.94)",
    ],
    [
      "a refund of several items, one with no quantity given",
      {
        intents: ["refund_request"],
        extracted: {
          orderNumbers: [],
          lineItems: [
            { title: "Ceramic Mug", quantity: 2 },
            { title: "Tea Towel", quantity: null },
          ],
          newAddress: null,
        },
      },
      "Customer wants: refund for 2 × Ceramic Mug and Tea Towel on order #5002 (confidence 0.94)",
    ],
    ["a refund with no items named", { intents: ["refund_request"] }, "Customer wants: refund on order #5002 (confidence 0.94)"],
    ["a cancellation", { intents: ["cancel_order"], confidence: 0.9 }, "Customer wants: cancel order #5002 (confidence 0.90)"],
    ["an address change", { intents: ["address_change"], extracted: halifaxToToronto }, "Customer wants: new address in Toronto for order #5002 (confidence 0.94)"],
    [
      "an address change with no city",
      { intents: ["address_change"] },
      "Customer wants: address change for order #5002 (confidence 0.94)",
    ],
    ["an order status question", {}, "Customer wants: status of order #5002 (confidence 0.94)"],
    [
      "two Intents, joined with and",
      { intents: ["order_status", "policy_question"] },
      "Customer wants: status of order #5002 and an answer from the Store policy (confidence 0.94)",
    ],
    ["something the agent doesn't handle", { intents: ["other"], snapshot: null }, "Customer wants: something the agent doesn't handle (confidence 0.94)"],
  ])("describes %s", (_, over, expected) => {
    expect(summaryLine(run(over))).toBe(expected);
  });

  it("takes the order number the customer wrote when the Run read no order", () => {
    expect(summaryLine(run({ snapshot: null, extracted: { ...noneExtracted, orderNumbers: ["order 5009"] } }))).toBe(
      "Customer wants: status of order #5009 (confidence 0.94)",
    );
  });

  it("says the order was not given when there is none", () => {
    expect(summaryLine(run({ intents: ["cancel_order"], snapshot: null }))).toBe(
      "Customer wants: cancel an order, order not given (confidence 0.94)",
    );
  });

  it("gives no confidence when Classify failed", () => {
    expect(summaryLine(run({ intents: [], confidence: null, extracted: null, snapshot: null, outcome: "classify_failed" }))).toBe(
      "Customer wants: not known, the agent couldn't read the message",
    );
  });
});
