import { describe, expect, it } from "vitest";
import { orderFacts } from "./order-facts";
import { snapshotOf } from "./testing/snapshot";

const TZ = "America/Halifax";

describe("orderFacts", () => {
  it("lists the Snapshot's facts in words, with its items and where it ships", () => {
    expect(orderFacts(snapshotOf(), TZ)).toEqual({
      facts: [
        { label: "Order", value: "#5002" },
        { label: "Placed", value: "Dec 20, 2026" },
        { label: "Shipping", value: "Unfulfilled" },
        { label: "Payment", value: "Paid" },
        { label: "Total", value: "$48.00" },
        { label: "Refunded", value: "$0.00" },
        { label: "Returns", value: "No return" },
      ],
      items: ["Ceramic Mug ×2", "Tea Towel ×1"],
      shipTo: ["Grace Lee", "12 Harbour Street", "Apt 4", "Halifax NS B3H 1A1", "Canada"],
    });
  });

  it("adds when a cancelled order was cancelled and why, and how much of each item shipped or was refunded", () => {
    const snapshot = snapshotOf({
      cancelledAt: "2026-12-22T02:30:00Z",
      cancelReason: "CUSTOMER",
      financialStatus: null,
      fulfillmentStatus: "PARTIALLY_FULFILLED",
      lineItems: [
        { id: "gid://shopify/LineItem/1", title: "Ceramic Mug", quantity: 2, fulfilledQuantity: 1, refundedQuantity: 1, unfulfilledQuantity: 0 },
      ],
      shippingAddress: null,
    });

    const { facts, items, shipTo } = orderFacts(snapshot, TZ);

    expect(facts).toContainEqual({ label: "Shipping", value: "Partially fulfilled" });
    expect(facts).toContainEqual({ label: "Payment", value: "Not known" });
    // 02:30 UTC on the 22nd is still the 21st in the store's time zone.
    expect(facts).toContainEqual({ label: "Cancelled", value: "Dec 21, 2026 (Customer)" });
    expect(items).toEqual(["Ceramic Mug ×2 · 1 shipped · 1 refunded"]);
    expect(shipTo).toBeNull();
  });
});
