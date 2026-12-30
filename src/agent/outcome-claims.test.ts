import { describe, expect, it } from "vitest";
import type { ActionKind } from "../store/actions";
import { unbackedDoneClaims, type OrderFacts, type Outcome } from "./outcome-claims";

const WITH_REFUND = { variables: { refundMethod: { originalPaymentMethodsRefund: true } } };

const rows: {
  name: string;
  reply: string;
  actions?: { kind: ActionKind; payload?: unknown }[];
  order?: OrderFacts;
  expected: Outcome[];
}[] = [
  // A change stated as done with nothing planned behind it.
  { name: "a refund stated as done, nothing planned", reply: "We've refunded the mug to your card.", expected: ["refund"] },
  { name: "a cancel stated as done, nothing planned", reply: "Your order #5004 has been cancelled.", expected: ["cancellation"] },
  { name: "an address change stated as done, nothing planned", reply: "Your delivery address has been updated to 12 Elm Road, Leeds.", expected: ["address"] },
  { name: "an address change in the first person, nothing planned", reply: "I've changed your shipping address to 12 Elm Road.", expected: ["address"] },
  { name: "a refund stated as done beside a planned cancel without a refund", reply: "Your order has been cancelled and refunded.", actions: [{ kind: "cancel_order", payload: {} }], expected: ["refund"] },
  { name: "a cancel stated as done beside a planned refund", reply: "We have cancelled your order.", actions: [{ kind: "refund_order" }], expected: ["cancellation"] },
  { name: "an address change stated as done beside a planned cancel", reply: "The address was changed and the order was cancelled.", actions: [{ kind: "cancel_order" }], expected: ["address"] },
  // A change stated as done that a planned Action or the order itself backs.
  { name: "a refund a planned refund backs", reply: "We've refunded the mug.", actions: [{ kind: "refund_order" }], expected: [] },
  { name: "a refund a planned cancel with a refund backs", reply: "Your order has been cancelled and refunded.", actions: [{ kind: "cancel_order", payload: WITH_REFUND }], expected: [] },
  { name: "an address change a planned update backs", reply: "Your delivery address has been changed.", actions: [{ kind: "update_shipping_address" }], expected: [] },
  { name: "a cancel the order already has", reply: "Your order was cancelled on December 3.", order: { cancelledAt: "2026-12-03" }, expected: [] },
  { name: "a refund the order already has", reply: "Your refund was issued last week.", order: { refunds: [{}] }, expected: [] },
  // Wording that states no change as done.
  { name: "a refusal", reply: "The order has shipped, so it cannot be cancelled and the address cannot be changed.", expected: [] },
  { name: "a negated change", reply: "Your address has not been changed.", expected: [] },
  { name: "a promise", reply: "We will refund the mug once it is back.", expected: [] },
];

describe("unbackedDoneClaims", () => {
  it.each(rows)("$name", ({ reply, actions = [], order = null, expected }) => {
    expect(unbackedDoneClaims(reply, actions, order)).toEqual(expected);
  });
});
