import { describe, expect, it } from "vitest";
import { REASON_TEXT } from "../inbox/reason-text";
import { whyHandedOffRows } from "./why-handed-off-text";

describe("whyHandedOffRows", () => {
  it("words each code as the Ticket list does, keeping the ranking", () => {
    expect(
      whyHandedOffRows([
        { code: "upset_customer", tickets: 3 },
        { code: "rejected", tickets: 2 },
        { code: "action_failed", tickets: 1 },
        { code: "order_changed", tickets: 1 },
      ]),
    ).toEqual([
      { code: "upset_customer", label: "Customer is upset", tickets: 3 },
      { code: "rejected", label: "You rejected the agent's plan", tickets: 2 },
      { code: "action_failed", label: "A change or reply didn't go through", tickets: 1 },
      { code: "order_changed", label: "The order changed while the agent was working on it", tickets: 1 },
    ]);
  });

  it("words the order-change code as the store's own policy, while the Ticket list keeps its words", () => {
    expect(whyHandedOffRows([{ code: "mutating_action", tickets: 4 }])).toEqual([
      { code: "mutating_action", label: "Order change (needs approval by design)", tickets: 4 },
    ]);
    expect(REASON_TEXT.mutating_action).toBe("Changes an order or money");
  });

  it("shows a code with no words as the code itself", () => {
    expect(whyHandedOffRows([{ code: "retired_code", tickets: 1 }])).toEqual([{ code: "retired_code", label: "retired_code", tickets: 1 }]);
  });

  it("has no rows when no Ticket was handed off", () => {
    expect(whyHandedOffRows([])).toEqual([]);
  });
});
