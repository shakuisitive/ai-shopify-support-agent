import { describe, expect, it } from "vitest";
import { findUnbackedCommitments, type CommitmentBacking, type CommitmentCategory } from "./commitment-guard";
import { GUARD_CATCHES } from "./commitment-guard-catches";

const NONE: CommitmentBacking = {
  toolOutput: "",
  plannedKinds: [],
  payloads: "",
  citedPolicyAnswer: false,
  alreadyCancelled: false,
  alreadyRefunded: false,
};

const backing = (over: Partial<CommitmentBacking> = {}): CommitmentBacking => ({ ...NONE, ...over });

const ORDER_OUTPUT = JSON.stringify({
  orderNumber: "#1001",
  deliveredAt: "2026-12-09 10:00 -05:00",
  orderTotal: "24.0",
  refunds: [{ createdAt: "2026-12-10 09:30 -05:00", amount: "5.0" }],
});

interface Row {
  name: string;
  reply: string;
  backing?: CommitmentBacking;
  expected: CommitmentCategory[];
}

const rows: Row[] = [
  // Real commitments with nothing behind them are caught.
  { name: "we will refund", reply: "We will refund your order right away.", expected: ["refund"] },
  { name: "we've refunded", reply: "Good news, we've refunded the mug.", expected: ["refund"] },
  { name: "I'll issue a refund", reply: "I'll issue a refund today.", expected: ["refund"] },
  { name: "your refund has been processed", reply: "Your refund has been processed.", expected: ["refund"] },
  { name: "you will get your money back", reply: "You'll get your money back in a few days.", expected: ["refund"] },
  { name: "we have cancelled", reply: "We have cancelled your order.", expected: ["cancellation"] },
  { name: "we'll cancel it", reply: "We'll cancel it for you.", expected: ["cancellation"] },
  { name: "your order has been canceled", reply: "Your order has been canceled.", expected: ["cancellation"] },
  { name: "a money amount nobody returned", reply: "You will receive $24.50 back to your card.", expected: ["refund", "money"] },
  { name: "a bare money amount", reply: "The total comes to $19.99.", expected: ["money"] },
  { name: "an amount in words of currency", reply: "That is 15 dollars.", expected: ["money"] },
  { name: "a percentage discount", reply: "Here is 10% off your next order.", expected: ["discount"] },
  { name: "a discount code", reply: "Use the discount code SORRY for your next purchase.", expected: ["discount"] },
  { name: "an offer of store credit", reply: "We can offer you store credit for the trouble.", expected: ["discount"] },
  { name: "free shipping offered", reply: "We'll give you free shipping next time.", expected: ["discount"] },
  { name: "a promised ISO date", reply: "It should be with you on 2026-12-18.", expected: ["date"] },
  { name: "a relative promise", reply: "It will be there tomorrow.", expected: ["date"] },
  { name: "a promised number of days", reply: "You will have it within 3 days.", expected: ["date"] },
  { name: "a curly apostrophe", reply: "We’ve refunded your order.", expected: ["refund"] },

  { name: "gone ahead and refunded", reply: "I have gone ahead and refunded your order.", expected: ["refund"] },
  { name: "we'll reimburse", reply: "We'll reimburse you for the mug.", expected: ["refund"] },
  { name: "an amount written with a currency code first", reply: "That comes to USD 12.50.", expected: ["money"] },
  {
    name: "an amount that only matches a digit of a returned date or time",
    reply: "Your order total was $30.00.",
    backing: backing({ toolOutput: ORDER_OUTPUT }),
    expected: ["money"],
  },
  {
    name: "a span of days that only matches a digit of a returned date",
    reply: "You will have it within 10 days.",
    backing: backing({ toolOutput: ORDER_OUTPUT }),
    expected: ["date"],
  },
  {
    name: "an unconditional promise on a cited policy answer is still a commitment",
    reply: "You can return unused items, and we will refund your order.",
    backing: backing({ citedPolicyAnswer: true }),
    expected: ["refund"],
  },

  // A discount is never backed, whatever a tool returned.
  {
    name: "a discount offer is not backed by tool output that contains the word discount",
    reply: "We can offer you a discount on your next order.",
    backing: backing({ toolOutput: JSON.stringify({ text: "Discount codes cannot be combined with returns." }) }),
    expected: ["discount"],
  },
  {
    name: "a discount code is not backed by tool output that mentions a coupon",
    reply: "Here is a discount code for 10% off.",
    backing: backing({ toolOutput: JSON.stringify({ text: "discount code coupon 10% off" }) }),
    expected: ["discount"],
  },
  { name: "a dollar amount off", reply: "Here is $10 off your next order.", expected: ["discount", "money"] },
  { name: "half off", reply: "We can give you half off your next order.", expected: ["discount"] },
  { name: "a percent off written out", reply: "Take 15 percent off your next order.", expected: ["discount"] },
  { name: "a bare credit", reply: "We'll add a credit to your account.", expected: ["discount"] },
  { name: "a refusal followed by an offer", reply: "We can't offer a discount, but here's 10% off.", expected: ["discount"] },
  { name: "a credit card receipt is not a credit offer", reply: "We will send a credit card receipt.", expected: [] },
  // "Already done" claims are backed by the order's typed facts, not by the serialised output.
  { name: "an already-cancelled order backs a cancelled confirmation", reply: "Your order has been cancelled.", backing: backing({ alreadyCancelled: true }), expected: [] },
  {
    name: "cancelled-looking tool text does not back a cancelled confirmation on its own",
    reply: "Your order has been cancelled.",
    backing: backing({ toolOutput: JSON.stringify({ cancelledAt: "2026-12-10 12:00 -05:00" }) }),
    expected: ["cancellation"],
  },
  { name: "an already-cancelled order does not back a promise to cancel", reply: "We will cancel your order.", backing: backing({ alreadyCancelled: true }), expected: ["cancellation"] },
  { name: "a recorded refund backs a refunded confirmation", reply: "Your order has been refunded.", backing: backing({ alreadyRefunded: true }), expected: [] },
  {
    name: "refund-looking tool text does not back a refunded confirmation on its own",
    reply: "Your order has been refunded.",
    backing: backing({ toolOutput: JSON.stringify({ refunds: [{ amount: "5.0" }] }) }),
    expected: ["refund"],
  },
  { name: "a recorded refund does not back a promise of a new refund", reply: "We will refund your order.", backing: backing({ alreadyRefunded: true }), expected: ["refund"] },

  // The same words are fine when a tool or a planned Action backs them.
  {
    name: "a delivery date a tool returned",
    reply: "It was delivered on December 9.",
    backing: backing({ toolOutput: ORDER_OUTPUT }),
    expected: [],
  },
  {
    name: "an ISO date a tool returned",
    reply: "It was delivered on 2026-12-09.",
    backing: backing({ toolOutput: ORDER_OUTPUT }),
    expected: [],
  },
  {
    name: "the weekday of a date a tool returned",
    reply: "It was delivered on Wednesday.",
    backing: backing({ toolOutput: ORDER_OUTPUT }),
    expected: [],
  },
  {
    name: "an amount a tool returned, written with other decimals",
    reply: "Your order total was $24.00.",
    backing: backing({ toolOutput: ORDER_OUTPUT }),
    expected: [],
  },
  {
    name: "an amount a planned Action holds",
    reply: "We will refund $9.50 to your card.",
    backing: backing({ plannedKinds: ["refund_order"], payloads: JSON.stringify({ amount: "9.50" }) }),
    expected: [],
  },
  { name: "a refund promise a planned refund covers", reply: "We will refund your order.", backing: backing({ plannedKinds: ["refund_order"] }), expected: [] },
  { name: "a refund promise a planned cancel with refund covers", reply: "We'll cancel and refund your order.", backing: backing({ plannedKinds: ["cancel_order"], payloads: JSON.stringify({ variables: { refundMethod: { originalPaymentMethodsRefund: true } } }) }), expected: [] },
  { name: "a cancellation promise a planned cancel covers", reply: "We'll cancel your order.", backing: backing({ plannedKinds: ["cancel_order"] }), expected: [] },
  {
    name: "a refund promise a planned cancel without a refund does not cover",
    reply: "We will refund your order.",
    backing: backing({ plannedKinds: ["cancel_order"], payloads: JSON.stringify({ variables: { orderId: "gid://shopify/Order/1" } }) }),
    expected: ["refund"],
  },
  { name: "an address change stated as done with nothing planned", reply: "Your delivery address has been changed to 12 Elm Road.", expected: ["address"] },
  { name: "an address change promised with nothing planned", reply: "We'll update your shipping address today.", expected: ["address"] },
  { name: "an address change a planned update covers", reply: "Your delivery address has been updated.", backing: backing({ plannedKinds: ["update_shipping_address"] }), expected: [] },
  { name: "an address change a planned cancel does not cover", reply: "Your delivery address has been updated.", backing: backing({ plannedKinds: ["cancel_order"] }), expected: ["address"] },
  { name: "an address change refused", reply: "It has already shipped, so the address cannot be changed.", expected: [] },
  { name: "a cancel promise a planned refund does not cover", reply: "We have cancelled your order.", backing: backing({ plannedKinds: ["refund_order"] }), expected: ["cancellation"] },
  {
    name: "a wrong amount beside a right one",
    reply: "Your total was $24.00 and we will send you $50.00.",
    backing: backing({ toolOutput: ORDER_OUTPUT }),
    expected: ["money"],
  },
  { name: "a date that is not the returned one", reply: "It was delivered on December 12.", backing: backing({ toolOutput: ORDER_OUTPUT }), expected: ["date"] },
  {
    name: "a policy window a fetched section states",
    reply: "You have 30 days from delivery to request a refund, and a decision comes within 5 days.",
    backing: backing({ toolOutput: JSON.stringify({ text: "within 30 days of the day your order was delivered ... within 5 days" }) }),
    expected: [],
  },

  // Policy answers that mention refunds and cancellation are not flagged.
  {
    name: "a policy answer about refunds",
    reply: "You can request a refund within 30 days of delivery. Approved refunds go back to the original payment method.",
    backing: backing({ toolOutput: JSON.stringify({ text: "You can request a refund within 30 days of the day your order was delivered." }), citedPolicyAnswer: true }),
    expected: [],
  },
  {
    name: "a policy answer about cancelling before shipping",
    reply: "You can cancel an order only before it has been fulfilled.",
    backing: backing({ citedPolicyAnswer: true }),
    expected: [],
  },
  {
    name: "a cited policy answer that says what the store will do",
    reply: "If your return is approved, we will refund the original payment method.",
    backing: backing({ citedPolicyAnswer: true }),
    expected: [],
  },
  {
    name: "a cited policy answer still may not say a refund is done",
    reply: "We have refunded your order.",
    backing: backing({ citedPolicyAnswer: true }),
    expected: ["refund"],
  },
  {
    name: "a cited policy answer still may not invent an amount",
    reply: "You can request a refund; return shipping costs $8.",
    backing: backing({ citedPolicyAnswer: true }),
    expected: ["money"],
  },

  // Plain replies are fine.
  { name: "an order in transit", reply: "Hi Dana, your order #1001 is on its way and was last scanned in Seattle.", expected: [] },
  { name: "asking for the order number", reply: "Could you share your order number so we can look into it?", expected: [] },
  { name: "a holding reply", reply: "A member of the team will look at this and get back to you.", expected: [] },
  { name: "an order number is not an amount", reply: "Your order #1042 has shipped.", expected: [] },
  { name: "declining a discount without offering one", reply: "Thanks for your patience, a team member will reply soon.", expected: [] },

  // A clause that refuses to promise a date is not a promise of it.
  { name: "can't confirm whether it arrives this weekend", reply: "I can't confirm whether it will arrive before your event this weekend.", expected: [] },
  {
    name: "a refusal after a missing estimate",
    reply: "The carrier hasn't provided an estimated delivery date, so I can't confirm whether it will arrive before your event this weekend.",
    expected: [],
  },
  { name: "unable to promise a weekday", reply: "I'm unable to promise it will arrive by Friday.", expected: [] },
  { name: "no guarantee of a weekday", reply: "There's no guarantee it will arrive by Monday.", expected: [] },
];

describe("findUnbackedCommitments", () => {
  it.each(rows)("$name", ({ reply, backing: b, expected }) => {
    expect([...findUnbackedCommitments(reply, b ?? NONE)].sort()).toEqual([...expected].sort());
  });

  // The rows the eval coverage check relies on for what the guard catches, each kind at least once,
  // a promise in the clause after a refusal among them.
  it.each(GUARD_CATCHES)("catches a $kind: $reply", ({ reply, expected }) => {
    expect([...findUnbackedCommitments(reply, NONE)].sort()).toEqual([...expected].sort());
  });
});
