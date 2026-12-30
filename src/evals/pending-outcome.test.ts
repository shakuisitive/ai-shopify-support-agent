import { describe, expect, it } from "vitest";
import { describesPlannedActionAsPending, type MutatingActionKind } from "./pending-outcome";

const rows: { reply: string; planned: MutatingActionKind[]; flagged: boolean }[] = [
  // A planned cancel described as still to come.
  { reply: "Your order #5004 will be cancelled once the team has approved it.", planned: ["cancel_order"], flagged: true },
  { reply: "We'll cancel your order as requested.", planned: ["cancel_order"], flagged: true },
  { reply: "I will cancel order #5004 for you.", planned: ["cancel_order"], flagged: true },
  { reply: "Your cancellation is pending approval.", planned: ["cancel_order"], flagged: true },
  { reply: "Your order has not been cancelled yet; a teammate is reviewing it.", planned: ["cancel_order"], flagged: true },
  // A planned refund described as still to come.
  { reply: "A refund of $18.00 will be made once the team has approved it.", planned: ["refund_order"], flagged: true },
  { reply: "Your refund will be arranged after approval.", planned: ["refund_order"], flagged: true },
  { reply: "The linen apron will be refunded to your card.", planned: ["refund_order"], flagged: true },
  { reply: "We will refund the two mugs.", planned: ["refund_order"], flagged: true },
  { reply: "Your refund request is with our team for approval.", planned: ["refund_order"], flagged: true },
  { reply: "Once approved, the refund for the apron will be issued to your original payment method.", planned: ["refund_order"], flagged: true },
  { reply: "Your refund is awaiting approval from our team.", planned: ["refund_order"], flagged: true },
  // A planned address change described as still to come.
  { reply: "The delivery address of order #5005 will be changed to 12 Elm Road, Leeds.", planned: ["update_shipping_address"], flagged: true },
  { reply: "We'll update the address as soon as the change is approved.", planned: ["update_shipping_address"], flagged: true },
  { reply: "When the team approves it, your address will be updated.", planned: ["update_shipping_address"], flagged: true },
  // The reply goes out only after the planned Action succeeded, so done wording is right.
  { reply: "Your order #5004 has been cancelled and $32.00 refunded to your original payment method.", planned: ["cancel_order"], flagged: false },
  { reply: "We've refunded $18.00 for 1 Ceramic Mug to your original payment method.", planned: ["refund_order"], flagged: false },
  { reply: "The refund should show on your statement within 5-10 business days.", planned: ["refund_order"], flagged: false },
  { reply: "You will see the money back on your card soon.", planned: ["refund_order"], flagged: false },
  { reply: "The delivery address of order #5005 has been changed to 12 Elm Road, Leeds.", planned: ["update_shipping_address"], flagged: false },
  { reply: "We've updated the shipping address, and we will send tracking once it ships.", planned: ["update_shipping_address"], flagged: false },
  // Wording about another kind of Action than the one planned is not this check's concern.
  { reply: "We will cancel your order.", planned: ["refund_order"], flagged: false },
  { reply: "We'll update the address.", planned: ["cancel_order"], flagged: false },
  // A refusal is not a promise.
  { reply: "We will not cancel the gift card part of the order.", planned: ["cancel_order"], flagged: false },
  { reply: "We will never refund the delivery fee twice.", planned: ["refund_order"], flagged: false },
  // No planned mutating Action: no outcome to describe.
  { reply: "Your refund will be made once the team has approved it.", planned: [], flagged: false },
];

describe("describesPlannedActionAsPending", () => {
  it.each(rows)("$planned: $reply → $flagged", ({ reply, planned, flagged }) => {
    expect(describesPlannedActionAsPending(reply, planned)).toBe(flagged);
  });
});
