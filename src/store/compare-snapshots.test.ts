import { describe, expect, it } from "vitest";
import { compareSnapshots } from "./compare-snapshots";
import type { Snapshot } from "./snapshot";

const base: Snapshot = {
  schemaVersion: 1,
  orderId: "gid://shopify/Order/1",
  name: "#5901",
  email: "ana.example@example.com",
  customerFirstName: "Ana",
  processedAt: "2026-12-14T00:03:44Z",
  currency: "PKR",
  fulfillmentStatus: "UNFULFILLED",
  financialStatus: "PAID",
  returnStatus: "NO_RETURN",
  cancelledAt: null,
  cancelReason: null,
  lineItems: [
    {
      id: "gid://shopify/LineItem/1",
      title: "Canvas Tote",
      quantity: 1,
      fulfilledQuantity: 0,
      refundedQuantity: 0,
      unfulfilledQuantity: 1,
    },
  ],
  totals: {
    orderTotal: { amount: "24.0", currencyCode: "PKR" },
    totalRefunded: { amount: "0.0", currencyCode: "PKR" },
  },
  refunds: [],
  shippingAddress: {
    firstName: "Ana",
    lastName: "Example",
    address1: "22 New Road",
    address2: null,
    city: "Springfield",
    province: null,
    provinceCode: null,
    zip: "00001",
    country: "Exampleland",
    countryCode: "PK",
  },
  fulfillments: [],
};

const with_ = (patch: Partial<Snapshot>): Snapshot => ({ ...base, ...patch });

describe("compareSnapshots", () => {
  it.each<[string, Snapshot, string[]]>([
    ["no change", with_({}), []],
    ["fulfillment status", with_({ fulfillmentStatus: "FULFILLED" }), ["fulfillmentStatus"]],
    [
      "cancelled",
      with_({ cancelledAt: "2026-12-15T00:00:00Z", cancelReason: "CUSTOMER" }),
      ["cancelled"],
    ],
    [
      "refunded total",
      with_({ totals: { ...base.totals, totalRefunded: { amount: "18.0", currencyCode: "PKR" } } }),
      ["refundedTotal"],
    ],
    [
      "shipping address",
      with_({ shippingAddress: { ...base.shippingAddress!, address1: "5 Other Street" } }),
      ["shippingAddress"],
    ],
    ["address removed", with_({ shippingAddress: null }), ["shippingAddress"]],
    ["financial status", with_({ financialStatus: "REFUNDED" }), ["financialStatus"]],
    ["return status", with_({ returnStatus: "RETURN_REQUESTED" }), ["returnStatus"]],
    [
      "several fields, in a fixed order",
      with_({
        returnStatus: "IN_PROGRESS",
        fulfillmentStatus: "FULFILLED",
        financialStatus: "PARTIALLY_REFUNDED",
        totals: { ...base.totals, totalRefunded: { amount: "5.0", currencyCode: "PKR" } },
      }),
      ["fulfillmentStatus", "refundedTotal", "financialStatus", "returnStatus"],
    ],
    [
      "facts outside the compared fields",
      with_({ customerFirstName: "Anna", processedAt: "2026-12-01T00:00:00Z" }),
      [],
    ],
    [
      "the same refunded total written with different padding",
      with_({ totals: { ...base.totals, totalRefunded: { amount: "0.00", currencyCode: "PKR" } } }),
      [],
    ],
  ])("%s", (_label, next, expected) => {
    expect(compareSnapshots(base, next)).toEqual(expected);
  });
});
