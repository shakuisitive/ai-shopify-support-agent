import type { Snapshot } from "../../store/snapshot";

/** Order #5002 for Grace at a fake demo address: two mugs and a tea towel, unfulfilled, paid in dollars. */
export function snapshotOf(over: Partial<Snapshot> = {}): Snapshot {
  return {
    schemaVersion: 1,
    orderId: "gid://shopify/Order/5002",
    name: "#5002",
    email: "grace@demo-store.test",
    customerFirstName: "Grace",
    processedAt: "2026-12-20T15:30:00Z",
    currency: "USD",
    fulfillmentStatus: "UNFULFILLED",
    financialStatus: "PAID",
    returnStatus: "NO_RETURN",
    cancelledAt: null,
    cancelReason: null,
    lineItems: [
      { id: "gid://shopify/LineItem/1", title: "Ceramic Mug", quantity: 2, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 2 },
      { id: "gid://shopify/LineItem/2", title: "Tea Towel", quantity: 1, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 1 },
    ],
    totals: { orderTotal: { amount: "48.00", currencyCode: "USD" }, totalRefunded: { amount: "0.00", currencyCode: "USD" } },
    refunds: [],
    shippingAddress: {
      firstName: "Grace",
      lastName: "Lee",
      address1: "12 Harbour Street",
      address2: "Apt 4",
      city: "Halifax",
      province: "Nova Scotia",
      provinceCode: "NS",
      zip: "B3H 1A1",
      country: "Canada",
      countryCode: "CA",
    },
    fulfillments: [],
    ...over,
  };
}
