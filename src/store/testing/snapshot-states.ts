import type { Snapshot } from "../snapshot";
import orderUnfulfilled from "../shopify/fixtures/order-unfulfilled.json";
import orderFulfilled from "../shopify/fixtures/order-fulfilled.json";
import orderPartlyFulfilled from "../shopify/fixtures/order-partly-fulfilled.synthetic.json";
import orderPartlyRefunded from "../shopify/fixtures/order-partly-refunded.json";
import orderCancelled from "../shopify/fixtures/order-cancelled.json";

/** Recorded order states and the snapshot each must produce, for tests only. */
const tote = "gid://shopify/LineItem/51134660870331";
const mug = "gid://shopify/LineItem/51134660903099";

const addressAna = {
  firstName: "Ana",
  lastName: "Example",
  address1: "1 Example Street",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: null,
  zip: "00000",
  country: "Exampleland",
  countryCode: "PK",
};
const addressNewRoad = { ...addressAna, address1: "22 New Road", zip: "00001" };

const pkr = (amount: string) => ({ amount, currencyCode: "PKR" });

const base = {
  schemaVersion: 1 as const,
  email: "ana.example@example.com",
  customerFirstName: "Ana",
  currency: "PKR",
  returnStatus: "NO_RETURN",
  cancelledAt: null,
  cancelReason: null,
  shippingAddress: addressNewRoad,
};

const parcelway1 = {
  id: "gid://shopify/Fulfillment/7439494709435",
  createdAt: "2026-12-07T10:00:00Z",
  status: "SUCCESS",
  displayStatus: "OUT_FOR_DELIVERY",
  carrier: "Parcelway",
  trackingNumber: "PW0000000001",
  trackingUrl: "https://parcelway.example/track/PW0000000001",
  estimatedDeliveryAt: null,
  deliveredAt: null,
  events: [
    { status: "IN_TRANSIT", happenedAt: "2026-12-08T09:00:00Z", message: "Departed origin hub" },
    { status: "OUT_FOR_DELIVERY", happenedAt: "2026-12-11T07:30:00Z", message: "Out for delivery" },
  ],
};

const parcelway2 = {
  id: "gid://shopify/Fulfillment/7439494799999",
  createdAt: "2026-12-08T10:00:00Z",
  status: "SUCCESS",
  displayStatus: "DELIVERED",
  carrier: "Parcelway",
  trackingNumber: "PW0000000002",
  trackingUrl: "https://parcelway.example/track/PW0000000002",
  estimatedDeliveryAt: "2026-12-12T12:00:00Z",
  deliveredAt: "2026-12-12T10:15:00Z",
  events: [
    { status: "IN_TRANSIT", happenedAt: "2026-12-09T09:00:00Z", message: "Departed origin hub" },
    { status: "DELIVERED", happenedAt: "2026-12-12T10:15:00Z", message: "Delivered to front door" },
  ],
};

const line = (id: string, title: string, quantity: number, fulfilled: number, refunded: number) => ({
  id,
  title,
  quantity,
  fulfilledQuantity: fulfilled,
  refundedQuantity: refunded,
  unfulfilledQuantity: quantity - fulfilled,
});

export interface State {
  label: string;
  fixture: { body: { data: unknown } };
  expected: Snapshot;
}

// Expected snapshots are written out by hand from the recorded responses.
export const states: State[] = [
  {
    label: "unfulfilled",
    fixture: orderUnfulfilled,
    expected: {
      ...base,
      shippingAddress: addressAna,
      orderId: "gid://shopify/Order/19092573192379",
      name: "#5901",
      processedAt: "2026-12-14T00:03:44Z",
      fulfillmentStatus: "UNFULFILLED",
      financialStatus: "PAID",
      lineItems: [line(tote, "Canvas Tote", 1, 0, 0), line(mug, "Ceramic Mug", 2, 0, 0)],
      totals: { orderTotal: pkr("61.0"), totalRefunded: pkr("0.0") },
      refunds: [],
      fulfillments: [],
    },
  },
  {
    label: "fulfilled with tracking events",
    fixture: orderFulfilled,
    expected: {
      ...base,
      orderId: "gid://shopify/Order/19092573192379",
      name: "#5901",
      processedAt: "2026-12-14T00:03:44Z",
      fulfillmentStatus: "FULFILLED",
      financialStatus: "PAID",
      lineItems: [line(tote, "Canvas Tote", 1, 1, 0), line(mug, "Ceramic Mug", 2, 2, 0)],
      totals: { orderTotal: pkr("61.0"), totalRefunded: pkr("0.0") },
      refunds: [],
      fulfillments: [parcelway1],
    },
  },
  {
    label: "partly fulfilled with two fulfillments",
    fixture: orderPartlyFulfilled,
    expected: {
      ...base,
      orderId: "gid://shopify/Order/19092573199999",
      name: "#5905",
      processedAt: "2026-12-14T00:03:44Z",
      fulfillmentStatus: "PARTIALLY_FULFILLED",
      financialStatus: "PAID",
      lineItems: [line(tote, "Canvas Tote", 1, 1, 0), line(mug, "Ceramic Mug", 2, 1, 0)],
      totals: { orderTotal: pkr("61.0"), totalRefunded: pkr("0.0") },
      refunds: [],
      fulfillments: [parcelway1, parcelway2],
    },
  },
  {
    label: "partly refunded",
    fixture: orderPartlyRefunded,
    expected: {
      ...base,
      orderId: "gid://shopify/Order/19092573192379",
      name: "#5901",
      processedAt: "2026-12-14T00:03:44Z",
      fulfillmentStatus: "FULFILLED",
      financialStatus: "PARTIALLY_REFUNDED",
      lineItems: [line(tote, "Canvas Tote", 1, 1, 0), line(mug, "Ceramic Mug", 2, 2, 1)],
      totals: { orderTotal: pkr("61.0"), totalRefunded: pkr("18.0") },
      refunds: [
        {
          id: "gid://shopify/Refund/1121274167483",
          createdAt: "2026-12-14T00:04:04Z",
          amount: pkr("18.0"),
          note: "spike: ticket T-001 action 0f324fc0-31c4-46b9-a945-30e56da2b602",
        },
      ],
      fulfillments: [parcelway1],
    },
  },
  {
    label: "cancelled",
    fixture: orderCancelled,
    expected: {
      ...base,
      shippingAddress: addressAna,
      orderId: "gid://shopify/Order/19092574994619",
      name: "#5902",
      processedAt: "2026-12-14T00:04:21Z",
      fulfillmentStatus: "FULFILLMENT_NOT_REQUIRED",
      financialStatus: "REFUNDED",
      cancelledAt: "2026-12-14T00:04:23Z",
      cancelReason: "CUSTOMER",
      lineItems: [
        line("gid://shopify/LineItem/51134664245435", "Canvas Tote", 1, 0, 1),
        line("gid://shopify/LineItem/51134664278203", "Ceramic Mug", 2, 0, 2),
      ],
      totals: { orderTotal: pkr("61.0"), totalRefunded: pkr("61.0") },
      refunds: [
        {
          id: "gid://shopify/Refund/1121274200251",
          createdAt: "2026-12-14T00:04:22Z",
          amount: pkr("61.0"),
          note: "Order canceled",
        },
      ],
      fulfillments: [],
    },
  },
];

