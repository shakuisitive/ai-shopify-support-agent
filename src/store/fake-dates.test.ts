import { describe, expect, it } from "vitest";
import type { SharedOrder } from "../evals/orders";
import { createFakeStore } from "./fake";
import { placeholderOrders } from "./testing/placeholder-orders";

const ZONE = "America/New_York";

const base: SharedOrder = {
  id: "gid://shopify/Order/9001",
  name: "#9001",
  email: "dana.example@example.com",
  customerFirstName: "Dana",
  processedDaysAgo: 0,
  currency: "USD",
  lineItems: [{ id: "gid://shopify/LineItem/9", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1 }],
  total: "24.0",
  totalRefunded: "0.0",
};

/** An order whose every date kind sits `n` calendar days back. */
const allKindsAt = (n: number): SharedOrder => ({
  ...base,
  processedDaysAgo: n,
  fulfillments: [
    {
      id: "gid://shopify/Fulfillment/1",
      created: { daysAgo: n },
      status: "SUCCESS",
      displayStatus: "DELIVERED",
      carrier: null,
      trackingNumber: null,
      trackingUrl: null,
      estimatedDeliveryAt: null,
      delivered: { daysAgo: n },
      events: [{ status: "DELIVERED", at: { daysAgo: n }, message: null }],
    },
  ],
  refunds: [{ id: "gid://shopify/Refund/1", at: { daysAgo: n }, amount: { amount: "1.0", currencyCode: "USD" }, note: null }],
});

async function snapshotOf(order: SharedOrder, now: string, timeZone = ZONE) {
  const store = createFakeStore({ now: new Date(now), timeZone, extraOrders: [order] });
  return store.buildSnapshot(order.id);
}

const datesOf = (s: Awaited<ReturnType<typeof snapshotOf>>) => ({
  processedAt: s.processedAt,
  createdAt: s.fulfillments[0]!.createdAt,
  happenedAt: s.fulfillments[0]!.events[0]!.happenedAt,
  deliveredAt: s.fulfillments[0]!.deliveredAt,
  refundCreatedAt: s.refunds[0]!.createdAt,
});

const allAt = (iso: string) => ({
  processedAt: iso,
  createdAt: iso,
  happenedAt: iso,
  deliveredAt: iso,
  refundCreatedAt: iso,
});

describe("fake store dates are calendar-day offsets in the store timezone", () => {
  it("keeps the wall-clock time of now across the March DST change", async () => {
    // now = 2026-03-10 11:00 EDT. Five days back is 2026-03-05 11:00 EST (DST began on 03-08).
    expect(datesOf(await snapshotOf(allKindsAt(5), "2026-03-10T15:00:00Z"))).toEqual(allAt("2026-03-05T16:00:00Z"));
  });

  it("keeps the wall-clock time of now across the November DST change", async () => {
    // now = 2026-11-03 10:00 EST. Five days back is 2026-10-29 10:00 EDT (DST ended on 11-01).
    expect(datesOf(await snapshotOf(allKindsAt(5), "2026-11-03T15:00:00Z"))).toEqual(allAt("2026-10-29T14:00:00Z"));
  });

  it("puts every date kind on the exact calendar day at -1, 0 and +1 day around a boundary", async () => {
    // now = 2026-04-05 00:30 EDT. 30 days back is 2026-03-06 00:30 EST, across the March change.
    const now = "2026-04-05T04:30:00Z";
    expect(datesOf(await snapshotOf(allKindsAt(29), now))).toEqual(allAt("2026-03-07T05:30:00Z"));
    expect(datesOf(await snapshotOf(allKindsAt(30), now))).toEqual(allAt("2026-03-06T05:30:00Z"));
    expect(datesOf(await snapshotOf(allKindsAt(31), now))).toEqual(allAt("2026-03-05T05:30:00Z"));
  });

  it("puts every date kind on the exact calendar day at -1, 0 and +1 day across the November change", async () => {
    // now = 2026-11-03 00:30 EST. 3 days back is 2026-10-31 00:30 EDT, across the November change.
    const now = "2026-11-03T05:30:00Z";
    expect(datesOf(await snapshotOf(allKindsAt(2), now))).toEqual(allAt("2026-11-01T04:30:00Z"));
    expect(datesOf(await snapshotOf(allKindsAt(3), now))).toEqual(allAt("2026-10-31T04:30:00Z"));
    expect(datesOf(await snapshotOf(allKindsAt(4), now))).toEqual(allAt("2026-10-30T04:30:00Z"));
  });

  it("lets a date name its own wall-clock time in the store timezone", async () => {
    const order: SharedOrder = { ...allKindsAt(1), refunds: [{ ...allKindsAt(1).refunds![0]!, at: { daysAgo: 1, time: "23:30" } }] };
    // 2026-11-02 23:30 EST is 2026-11-03T04:30Z.
    expect((await snapshotOf(order, "2026-11-03T15:00:00Z")).refunds[0]!.createdAt).toBe("2026-11-03T04:30:00Z");
  });

  it("still serves the placeholder orders by whole-day age", async () => {
    const store = createFakeStore({ now: new Date("2026-12-14T00:00:00Z"), extraOrders: placeholderOrders });
    expect((await store.findOrdersByNumber("#1001"))[0]!.processedAt).toBe("2026-12-09T00:00:00Z");
  });
});
