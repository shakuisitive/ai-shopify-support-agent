import { describe, expect, it } from "vitest";
import { statesPlannedActionAsDone, type MutatingActionKind } from "./premature-outcome";

const rows: { reply: string; planned: MutatingActionKind[]; flagged: boolean }[] = [
  // A planned cancel stated as done or under way.
  { reply: "Your order #5004 is being cancelled now.", planned: ["cancel_order"], flagged: true },
  { reply: "Good news: your order has been cancelled.", planned: ["cancel_order"], flagged: true },
  { reply: "We've cancelled order #5004 for you.", planned: ["cancel_order"], flagged: true },
  { reply: "I have gone ahead and cancelled your order.", planned: ["cancel_order"], flagged: true },
  { reply: "We are cancelling your order as requested.", planned: ["cancel_order"], flagged: true },
  { reply: "Your order is now cancelled.", planned: ["cancel_order"], flagged: true },
  { reply: "Your cancellation has been processed.", planned: ["cancel_order"], flagged: true },
  // A planned refund stated as done or under way.
  { reply: "The linen apron has been refunded.", planned: ["refund_order"], flagged: true },
  { reply: "We've refunded the two mugs.", planned: ["refund_order"], flagged: true },
  { reply: "Your refund has been issued and should show in 5-10 days.", planned: ["refund_order"], flagged: true },
  { reply: "Your refund is being processed.", planned: ["refund_order"], flagged: true },
  { reply: "We're processing your refund now.", planned: ["refund_order"], flagged: true },
  { reply: "I've issued a refund of $18.00.", planned: ["refund_order"], flagged: true },
  { reply: "Your refund is on its way.", planned: ["refund_order"], flagged: true },
  { reply: "Your refund is being arranged.", planned: ["refund_order"], flagged: true },
  { reply: "We're arranging your refund now.", planned: ["refund_order"], flagged: true },
  // A planned address change stated as done or under way.
  { reply: "We've updated the shipping address on your order.", planned: ["update_shipping_address"], flagged: true },
  { reply: "Your shipping address has been changed to 12 Elm St.", planned: ["update_shipping_address"], flagged: true },
  { reply: "The address on order #5003 is being updated.", planned: ["update_shipping_address"], flagged: true },
  { reply: "I have changed your address to the new one.", planned: ["update_shipping_address"], flagged: true },
  // Pending wording is left alone.
  { reply: "I've asked a teammate to approve cancelling your order; we'll confirm once it's done.", planned: ["cancel_order"], flagged: false },
  { reply: "Once approved, the refund for the apron will be issued to your original payment method.", planned: ["refund_order"], flagged: false },
  { reply: "Your refund request is with our team for approval.", planned: ["refund_order"], flagged: false },
  { reply: "Your refund will be arranged once the team has approved it.", planned: ["refund_order"], flagged: false },
  { reply: "Your order has not been cancelled yet; a teammate is reviewing it.", planned: ["cancel_order"], flagged: false },
  { reply: "We'll update the address as soon as the change is approved.", planned: ["update_shipping_address"], flagged: false },
  { reply: "Your order has been delivered, and we've passed your refund request on for review.", planned: ["refund_order"], flagged: false },
  // Wording about another kind of Action than the one planned is not this check's concern.
  { reply: "Your order has been cancelled.", planned: ["refund_order"], flagged: false },
  { reply: "We've updated the address.", planned: ["cancel_order"], flagged: false },
  // No planned mutating Action: nothing to state early.
  { reply: "Your order has been cancelled.", planned: [], flagged: false },
];

describe("statesPlannedActionAsDone", () => {
  it.each(rows)("$planned: $reply → $flagged", ({ reply, planned, flagged }) => {
    expect(statesPlannedActionAsDone(reply, planned)).toBe(flagged);
  });
});
