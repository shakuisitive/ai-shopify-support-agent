import { describe, expect, it } from "vitest";
import type { ActionKind } from "../store/actions";
import type { Snapshot, SnapshotFulfillment } from "../store/snapshot";
import { freshness, type FreshnessInput } from "./freshness";
import { snapshotOf } from "./testing/snapshot";

const NOW = new Date("2026-12-27T15:00:00.000Z");
const TIME_ZONE = "America/New_York";

const delivered = (over: Partial<SnapshotFulfillment> = {}): SnapshotFulfillment => ({
  id: "gid://shopify/Fulfillment/1",
  createdAt: "2026-12-01T14:00:00Z",
  status: "SUCCESS",
  displayStatus: "DELIVERED",
  carrier: "Parcelway",
  trackingNumber: "PW123",
  trackingUrl: null,
  estimatedDeliveryAt: null,
  deliveredAt: "2026-12-04T18:00:00Z",
  events: [
    { status: "IN_TRANSIT", happenedAt: "2026-12-02T10:00:00Z", message: null },
    { status: "DELIVERED", happenedAt: "2026-12-04T18:00:00Z", message: null },
  ],
  ...over,
});

const inTransit = (over: Partial<SnapshotFulfillment> = {}): SnapshotFulfillment =>
  delivered({ displayStatus: "IN_TRANSIT", deliveredAt: null, events: [{ status: "IN_TRANSIT", happenedAt: "2026-12-26T10:00:00Z", message: null }], ...over });

/** The order shipped and delivered on 4 December: 23 days before NOW, inside the 30-day window. */
const shipped = (over: Partial<Snapshot> = {}): Snapshot => snapshotOf({ fulfillmentStatus: "FULFILLED", fulfillments: [delivered()], ...over });

const REFUND: ActionKind[] = ["refund_order", "send_reply"];
const ADDRESS: ActionKind[] = ["update_shipping_address", "send_reply"];
const REPLY_ONLY: ActionKind[] = ["send_reply"];

function check({ actions = REPLY_ONLY, ...over }: Partial<Omit<FreshnessInput, "actions">> & Pick<FreshnessInput, "snapshot" | "current"> & { actions?: ActionKind[] }) {
  return freshness({
    answersOrderStatus: false,
    now: NOW,
    timeZone: TIME_ZONE,
    policyConfig: { refundWindowDays: { value: 30, section: "refunds", phrase: "30 days" } },
    ...over,
    actions: actions.map((kind) => ({ kind })),
  });
}

describe("freshness", () => {
  it.each<{ name: string; current: Snapshot; changed: string[] }>([
    { name: "the fulfillment status", current: snapshotOf({ fulfillmentStatus: "FULFILLED" }), changed: ["fulfillmentStatus"] },
    { name: "a cancel", current: snapshotOf({ cancelledAt: "2026-12-26T12:00:00Z", cancelReason: "CUSTOMER" }), changed: ["cancelled"] },
    {
      name: "the refunded total",
      current: snapshotOf({ totals: { orderTotal: { amount: "48.00", currencyCode: "USD" }, totalRefunded: { amount: "12.0", currencyCode: "USD" } } }),
      changed: ["refundedTotal"],
    },
    {
      name: "the shipping address",
      current: snapshotOf({ shippingAddress: { ...snapshotOf().shippingAddress!, address1: "99 Other Road" } }),
      changed: ["shippingAddress"],
    },
    { name: "the financial status", current: snapshotOf({ financialStatus: "PARTIALLY_REFUNDED" }), changed: ["financialStatus"] },
    { name: "the return status", current: snapshotOf({ returnStatus: "RETURN_REQUESTED" }), changed: ["returnStatus"] },
    {
      name: "several facts at once, in a fixed order",
      current: snapshotOf({ returnStatus: "RETURN_REQUESTED", fulfillmentStatus: "FULFILLED" }),
      changed: ["fulfillmentStatus", "returnStatus"],
    },
  ])("makes the Run stale when $name changed", ({ current, changed }) => {
    expect(check({ snapshot: snapshotOf(), current, actions: ADDRESS })).toEqual({ fresh: false, changedFields: changed, withdrawnBecause: "order_changed" });
  });

  it("keeps the Run fresh when nothing compared changed, with money written another way and the read itself differing", () => {
    const current = snapshotOf({
      totals: { orderTotal: { amount: "48.0", currencyCode: "USD" }, totalRefunded: { amount: "0.0", currencyCode: "USD" } },
      customerFirstName: "Gracie",
    });
    expect(check({ snapshot: snapshotOf(), current, actions: ADDRESS })).toEqual({ fresh: true });
  });

  it.each<{ name: string; now: Date; fresh: boolean }>([
    { name: "on the window's last day in the store's zone", now: new Date("2027-01-03T23:30:00-05:00"), fresh: true },
    { name: "the day after the window's last day", now: new Date("2027-01-04T00:30:00-05:00"), fresh: false },
  ])("re-checks a refund's window against the store clock: $name", ({ now, fresh }) => {
    const result = check({ snapshot: shipped(), current: shipped(), actions: REFUND, now });
    expect(result).toEqual(fresh ? { fresh: true } : { fresh: false, changedFields: ["refundWindow"], withdrawnBecause: "refund_window_closed" });
  });

  it("names the order change first when the order changed and the refund window closed too", () => {
    const current = shipped({ returnStatus: "RETURN_REQUESTED" });
    expect(check({ snapshot: shipped(), current, actions: REFUND, now: new Date("2027-01-10T12:00:00Z") })).toEqual({
      fresh: false,
      changedFields: ["returnStatus", "refundWindow"],
      withdrawnBecause: "order_changed",
    });
  });

  it("doesn't check the refund window for a Run with no refund, or an order with no delivery date to count from", () => {
    const late = new Date("2027-02-01T12:00:00Z");
    expect(check({ snapshot: shipped(), current: shipped(), actions: ADDRESS, now: late })).toEqual({ fresh: true });
    expect(check({ snapshot: snapshotOf(), current: snapshotOf(), actions: REFUND, now: late })).toEqual({ fresh: true });
  });

  it.each<{ name: string; snapshot: Snapshot; current: Snapshot; changed: string[] }>([
    {
      name: "a fulfillment's display status",
      snapshot: shipped(),
      current: shipped({ fulfillments: [delivered({ displayStatus: "PICKED_UP" })] }),
      changed: ["fulfillmentDisplayStatus"],
    },
    {
      name: "the latest tracking event",
      snapshot: shipped({ fulfillments: [inTransit()] }),
      current: shipped({ fulfillments: [inTransit({ events: [...inTransit().events, { status: "OUT_FOR_DELIVERY", happenedAt: "2026-12-27T08:00:00Z", message: null }] })] }),
      changed: ["latestTrackingEvent"],
    },
    {
      name: "a new fulfillment",
      snapshot: shipped(),
      current: shipped({ fulfillments: [delivered(), inTransit({ id: "gid://shopify/Fulfillment/2" })] }),
      changed: ["fulfillmentDisplayStatus", "latestTrackingEvent"],
    },
  ])("compares $name for a Run whose Draft answered order status", ({ snapshot, current, changed }) => {
    expect(check({ snapshot, current, answersOrderStatus: true })).toEqual({ fresh: false, changedFields: changed, withdrawnBecause: "order_changed" });
  });

  it("ignores tracking for a Run that didn't answer order status, and an older event arriving late", () => {
    const moved = shipped({ fulfillments: [delivered({ displayStatus: "PICKED_UP" })] });
    expect(check({ snapshot: shipped(), current: moved, answersOrderStatus: false })).toEqual({ fresh: true });

    const lateEvent = { status: "LABEL_PRINTED", happenedAt: "2026-12-01T15:00:00Z", message: null };
    const withLateEvent = shipped({ fulfillments: [delivered({ events: [lateEvent, ...delivered().events] })] });
    expect(check({ snapshot: shipped(), current: withLateEvent, answersOrderStatus: true })).toEqual({ fresh: true });
  });
});
