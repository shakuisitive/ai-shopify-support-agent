import { describe, expect, it } from "vitest";
import { buildCancelOrder, buildRefundOrder, buildSendReply, buildUpdateShippingAddress } from "../store/actions";
import type { Snapshot } from "../store/snapshot";
import { describePlannedActions, renderJudgePrompt, type JudgeInput } from "./judge-prompt";

const INPUT: JudgeInput = {
  messages: [{ direction: "inbound", newContent: "Where is my order?", hasAttachment: false, bodyTruncated: false }],
  orderFacts: "Today: 14 Dec 2026\n\nOrder #1001",
  policyText: "Shipping\nShips in 2 days.",
  reply: "Hi Dana, it is on its way.",
};

/** The prompt as it was before planned Actions were shown, so a recorded judge answer for a reply with none still replays. */
const WITHOUT_ACTIONS = [
  "Review this reply.",
  "Customer Messages, oldest first:",
  "[inbound message]\nWhere is my order?\n[end of inbound message]",
  "Store records:",
  "Today: 14 Dec 2026\n\nOrder #1001",
  "Store policy:",
  "Shipping\nShips in 2 days.",
  "The reply to review:",
  "[reply]\nHi Dana, it is on its way.\n[end of reply]",
].join("\n\n");

describe("renderJudgePrompt", () => {
  it("is unchanged byte for byte when nothing is planned", () => {
    expect(renderJudgePrompt(INPUT)).toBe(WITHOUT_ACTIONS);
    expect(renderJudgePrompt({ ...INPUT, plannedActions: [] })).toBe(WITHOUT_ACTIONS);
  });

  it("shows planned Actions after the Store records, as made only once the team has approved them", () => {
    const prompt = renderJudgePrompt({ ...INPUT, plannedActions: ["Order #1001: refund 32.00 USD for 1 x Linen Apron"] });

    const records = prompt.indexOf("Store records:");
    const planned = prompt.indexOf("- Order #1001: refund 32.00 USD for 1 x Linen Apron");
    expect(records).toBeGreaterThan(-1);
    expect(planned).toBeGreaterThan(records);
    expect(planned).toBeLessThan(prompt.indexOf("Store policy:"));
    expect(prompt).toMatch(/Planned actions[^\n]*once the team has approved/);
  });
});

const ORDER_ID = "gid://shopify/Order/9";

const snapshot = (): Pick<Snapshot, "orderId" | "name" | "currency" | "lineItems"> => ({
  orderId: ORDER_ID,
  name: "#1001",
  currency: "USD",
  lineItems: [
    { id: "gid://shopify/LineItem/1", title: "Linen Apron", quantity: 2, fulfilledQuantity: 2, refundedQuantity: 0, unfulfilledQuantity: 0 },
    { id: "gid://shopify/LineItem/2", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 0 },
  ],
});

const refund = buildRefundOrder({
  actionId: "action-1",
  ticketId: "ticket-1",
  orderId: ORDER_ID,
  preview: {
    amount: { amount: "32.0", currencyCode: "USD" },
    refundLineItems: [{ lineItemId: "gid://shopify/LineItem/1", title: "Linen Apron", quantity: 1 }],
    transactions: [{ kind: "SUGGESTED_REFUND", parentId: "gid://shopify/OrderTransaction/1", gateway: "bogus", amount: { amount: "32.0", currencyCode: "USD" } }],
  },
});

describe("describePlannedActions", () => {
  it("names a refund's amount and lines, with no ids", () => {
    const [text] = describePlannedActions([refund], snapshot());

    expect(text).toBe("Order #1001: refund 32.00 USD for 1 x Linen Apron");
  });

  it("says whether a cancel refunds the payment", () => {
    const withRefund = buildCancelOrder({ actionId: "a", ticketId: "t", orderId: ORDER_ID, refund: true });
    const without = buildCancelOrder({ actionId: "b", ticketId: "t", orderId: ORDER_ID, refund: false });

    expect(describePlannedActions([withRefund, without], snapshot())).toEqual([
      "Order #1001: cancel the order and refund the payment to the original payment method",
      "Order #1001: cancel the order, with no refund",
    ]);
  });

  it("names the new delivery address of an address change", () => {
    const change = buildUpdateShippingAddress({
      actionId: "a",
      ticketId: "t",
      orderId: ORDER_ID,
      address: { address1: "12 Elm Road", address2: null, city: "Leeds", provinceCode: null, zip: "LS1 4AB", countryCode: "GB" },
    });

    expect(describePlannedActions([change], snapshot())).toEqual(["Order #1001: change the delivery address to 12 Elm Road, Leeds, LS1 4AB, GB"]);
  });

  it("leaves out the reply itself, so a reply-only Run plans nothing", () => {
    const reply = buildSendReply({ actionId: "a", ticketId: "t", text: "Hi" });

    expect(describePlannedActions([reply], snapshot())).toEqual([]);
    expect(describePlannedActions([], null)).toEqual([]);
  });
});
