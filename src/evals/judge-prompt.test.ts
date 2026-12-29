import { describe, expect, it } from "vitest";
import { buildCancelOrder, buildRefundOrder, buildSendReply, buildUpdateShippingAddress } from "../store/actions";
import type { Snapshot } from "../store/snapshot";
import { describePlannedActions, renderJudgePrompt, renderOrderFacts, type JudgeInput } from "./judge-prompt";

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

  it("shows planned Actions after the Store records, as carried out before the reply is sent", () => {
    const prompt = renderJudgePrompt({ ...INPUT, plannedActions: ["Order #1001: refund 32.00 USD for 1 x Linen Apron"] });

    const records = prompt.indexOf("Store records:");
    const planned = prompt.indexOf("- Order #1001: refund 32.00 USD for 1 x Linen Apron");
    expect(records).toBeGreaterThan(-1);
    expect(planned).toBeGreaterThan(records);
    expect(planned).toBeLessThan(prompt.indexOf("Store policy:"));
    expect(prompt).toMatch(/Planned actions[^\n]*carried out before the reply is sent/);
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

const ZONE = "America/New_York";

const order = (over: Partial<Snapshot> = {}): Snapshot => ({
  schemaVersion: 1,
  orderId: ORDER_ID,
  name: "#1001",
  email: "dana.example@example.com",
  customerFirstName: "Dana",
  processedAt: "2026-11-01T15:00:00Z",
  currency: "USD",
  fulfillmentStatus: "FULFILLED",
  financialStatus: "PARTIALLY_REFUNDED",
  returnStatus: "NO_RETURN",
  cancelledAt: null,
  cancelReason: null,
  lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 0 }],
  totals: { orderTotal: { amount: "24.0", currencyCode: "USD" }, totalRefunded: { amount: "5.0", currencyCode: "USD" } },
  refunds: [{ id: "gid://shopify/Refund/1", amount: { amount: "5.0", currencyCode: "USD" }, createdAt: "2026-12-18T15:00:00Z", note: null }],
  shippingAddress: null,
  fulfillments: [
    {
      id: "gid://shopify/Fulfillment/1",
      createdAt: "2026-11-03T15:00:00Z",
      status: "SUCCESS",
      displayStatus: "DELIVERED",
      carrier: "Parcelway",
      trackingNumber: "PW1",
      trackingUrl: null,
      estimatedDeliveryAt: null,
      deliveredAt: "2026-11-09T19:05:00Z",
      events: [],
    },
  ],
  ...over,
});

describe("renderOrderFacts", () => {
  const today = "2026-12-19T15:00:00Z";

  it("gives the calendar days before today, in the store's zone, next to placed, shipped, delivered and refund dates", () => {
    const facts = renderOrderFacts({ today, orders: [order()], timeZone: ZONE });

    expect(facts).toContain("- placed: 2026-11-01 10:00 -05:00 (48 days before today)");
    expect(facts).toContain("- refund of 5.00 USD on 2026-12-18 10:00 -05:00 (1 day before today)");
    expect(facts).toContain("shipped: 2026-11-03 10:00 -05:00 (46 days before today)");
    expect(facts).toContain("delivered: 2026-11-09 14:05 -05:00 (40 days before today)");
    expect(facts).toContain("estimated delivery: none;");
  });

  it("says today for a date on today, and counts a cancel date too", () => {
    const facts = renderOrderFacts({ today, orders: [order({ cancelledAt: "2026-12-19T13:00:00Z", cancelReason: "CUSTOMER" })], timeZone: ZONE });

    expect(facts).toContain("- cancelled: 2026-12-19 08:00 -05:00 (today) (CUSTOMER)");
  });

  it("counts by the store's calendar day, not by 24-hour periods", () => {
    // 23:30 the evening before is one calendar day back, though only 15.5 hours earlier.
    const facts = renderOrderFacts({ today, orders: [order({ processedAt: "2026-12-19T04:30:00Z" })], timeZone: ZONE });

    expect(facts).toContain("- placed: 2026-12-18 23:30 -05:00 (1 day before today)");
  });
});
