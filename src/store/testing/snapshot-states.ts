import type { Snapshot } from "../snapshot";
import orderUnfulfilled from "../shopify/fixtures/order-unfulfilled.json";
import orderFulfilled from "../shopify/fixtures/order-fulfilled.json";
import orderPartlyFulfilled from "../shopify/fixtures/order-partly-fulfilled.json";
import orderTwoFulfillments from "../shopify/fixtures/order-partly-fulfilled.synthetic.json";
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
const usd = (amount: string) => ({ amount, currencyCode: "USD" });

/** The seeded demo orders read back live. Their fulfillment and refund times are when the seed ran. */
const live = {
  schemaVersion: 1 as const,
  currency: "USD",
  returnStatus: "NO_RETURN",
  cancelledAt: null,
  cancelReason: null,
};

const usAddress = (
  firstName: string, lastName: string, address1: string, address2: string | null,
  city: string, province: string, provinceCode: string, zip: string,
) => ({ firstName, lastName, address1, address2, city, province, provinceCode, zip, country: "United States", countryCode: "US" });

const tracked = (
  id: string, createdAt: string, displayStatus: string, number: string, deliveredAt: string | null,
  events: { status: string; happenedAt: string; message: string }[],
) => ({
  id, createdAt, status: "SUCCESS", displayStatus, carrier: "Parcelway", trackingNumber: number,
  trackingUrl: `https://example.com/track/${number}`, estimatedDeliveryAt: null, deliveredAt, events,
});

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
      ...live,
      email: "shopper+dan@example.test",
      customerFirstName: "Dan",
      shippingAddress: usAddress("Dan", "Reyes", "1530 Cedar Ridge Drive", null, "Austin", "Texas", "TX", "78745"),
      orderId: "gid://shopify/Order/19127587340475",
      name: "#5009",
      processedAt: "2026-12-21T13:50:00Z",
      fulfillmentStatus: "FULFILLED",
      financialStatus: "PAID",
      lineItems: [
        line("gid://shopify/LineItem/51198869012667", "Enamel Pin Set", 1, 1, 0),
        line("gid://shopify/LineItem/51198869045435", "Canvas Tote", 1, 1, 0),
      ],
      totals: { orderTotal: usd("36.0"), totalRefunded: usd("0.0") },
      refunds: [],
      fulfillments: [
        tracked("gid://shopify/Fulfillment/7479537238203", "2026-12-24T20:27:04Z", "OUT_FOR_DELIVERY", "PW500901", null, [
          { status: "IN_TRANSIT", happenedAt: "2026-12-22T22:00:00Z", message: "Picked up by Parcelway" },
          { status: "OUT_FOR_DELIVERY", happenedAt: "2026-12-23T12:30:00Z", message: "Out for delivery" },
        ]),
      ],
    },
  },
  {
    label: "partly fulfilled",
    fixture: orderPartlyFulfilled,
    expected: {
      ...live,
      email: "shopper+frank@example.test",
      customerFirstName: "Frank",
      shippingAddress: usAddress("Frank", "Okafor", "31 Pemberton Street", null, "Cambridge", "Massachusetts", "MA", "02139"),
      orderId: "gid://shopify/Order/19127589142715",
      name: "#5013",
      processedAt: "2026-12-14T19:50:00Z",
      fulfillmentStatus: "PARTIALLY_FULFILLED",
      financialStatus: "PAID",
      lineItems: [
        line("gid://shopify/LineItem/51198872879291", "Linen Apron", 1, 1, 0),
        line("gid://shopify/LineItem/51198872912059", "Enamel Pin Set", 1, 0, 0),
      ],
      totals: { orderTotal: usd("44.0"), totalRefunded: usd("0.0") },
      refunds: [],
      fulfillments: [
        tracked("gid://shopify/Fulfillment/7479538581691", "2026-12-24T20:28:00Z", "IN_TRANSIT", "PW501301", null, [
          { status: "IN_TRANSIT", happenedAt: "2026-12-15T23:10:00Z", message: "Picked up by Parcelway" },
          { status: "IN_TRANSIT", happenedAt: "2026-12-21T12:40:00Z", message: "Arrived at sorting center" },
        ]),
      ],
    },
  },
  {
    label: "partly fulfilled with two fulfillments",
    fixture: orderTwoFulfillments,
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
      ...live,
      email: "shopper+erin@example.test",
      customerFirstName: "Erin",
      shippingAddress: usAddress("Erin", "Walsh", "960 Harbor View Road", "Unit 12", "Tacoma", "Washington", "WA", "98403"),
      orderId: "gid://shopify/Order/19127588749499",
      name: "#5012",
      processedAt: "2026-11-26T22:20:00Z",
      fulfillmentStatus: "FULFILLED",
      financialStatus: "PARTIALLY_REFUNDED",
      lineItems: [
        line("gid://shopify/LineItem/51198872027323", "Ceramic Mug", 1, 1, 1),
        line("gid://shopify/LineItem/51198872060091", "Canvas Tote", 1, 1, 0),
      ],
      totals: { orderTotal: usd("42.0"), totalRefunded: usd("18.0") },
      refunds: [
        {
          id: "gid://shopify/Refund/1126094962875",
          createdAt: "2026-12-24T20:27:57Z",
          amount: usd("18.0"),
          note: "Mug handle chipped",
        },
      ],
      fulfillments: [
        tracked("gid://shopify/Fulfillment/7479538286779", "2026-12-24T20:27:53Z", "DELIVERED", "PW501201", "2026-11-30T17:40:00Z", [
          { status: "IN_TRANSIT", happenedAt: "2026-11-27T21:30:00Z", message: "Picked up by Parcelway" },
          { status: "DELIVERED", happenedAt: "2026-11-30T17:40:00Z", message: "Left at front door" },
        ]),
      ],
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

