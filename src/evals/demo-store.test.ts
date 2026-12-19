import { describe, expect, it } from "vitest";
import { agentConfig } from "../agent/config";
import { isInsideRefundWindow, isTrackingStale } from "../agent/dates";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import type { Snapshot } from "../store/snapshot";
import { demoStore, demoStoreSchema, evalEmailForTag, type DemoStore } from "./orders";

const ZONE = "America/New_York";
const NOW = new Date("2026-12-19T15:00:00Z");

describe("demo store roles", () => {
  const store = createFakeStore({ now: NOW, timeZone: ZONE });
  const ordersOf = async (tag: string): Promise<Snapshot[]> => {
    const refs = await store.findOrdersByEmail(evalEmailForTag(tag));
    return Promise.all(refs.map((r) => store.buildSnapshot(r.id)));
  };
  const delivered = (s: Snapshot) => s.fulfillments.flatMap((f) => (f.deliveredAt ? [f.deliveredAt] : []));
  const inWindow = (s: Snapshot) => isInsideRefundWindow(delivered(s), NOW, ZONE, policyConfig.refundWindowDays.value);
  const latestStatus = (s: Snapshot) => s.fulfillments[0]?.events.at(-1)?.status;
  const stale = (s: Snapshot) =>
    s.fulfillments.some((f) => isTrackingStale(f, NOW, ZONE, agentConfig.staleTrackingDays));
  const daysBefore = (iso: string) => Math.round((NOW.getTime() - Date.parse(iso)) / 86_400_000);

  it("gives Alice one order, in transit", async () => {
    const [only, ...rest] = await ordersOf("alice");
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ fulfillmentStatus: "FULFILLED", fulfillments: [{ displayStatus: "IN_TRANSIT", deliveredAt: null }] });
    expect(stale(only!)).toBe(false);
  });

  it("gives Bob two recent orders, one delivered inside the window holding Ceramic Mug ×2 plus a second line", async () => {
    const orders = await ordersOf("bob");
    expect(orders).toHaveLength(2);
    const mugs = orders.filter(inWindow);
    expect(mugs).toHaveLength(1);
    expect(mugs[0]!.lineItems).toHaveLength(2);
    expect(mugs[0]!.lineItems).toContainEqual(expect.objectContaining({ title: "Ceramic Mug", quantity: 2 }));
  });

  it("gives Carol two unfulfilled orders with a shipping address", async () => {
    const open = (await ordersOf("carol")).filter((s) => s.fulfillmentStatus === "UNFULFILLED" && s.shippingAddress !== null);
    expect(open).toHaveLength(2);
  });

  it("gives Dan an order delivered outside the window about 40 days ago, processed about 45, and a fully refunded order", async () => {
    const orders = await ordersOf("dan");
    const late = orders.find((s) => delivered(s).length > 0 && !inWindow(s));
    expect(daysBefore(late!.processedAt)).toBeGreaterThanOrEqual(44);
    expect(daysBefore(delivered(late!)[0]!)).toBeGreaterThanOrEqual(39);
    expect(orders.some((s) => s.financialStatus === "REFUNDED" && s.lineItems.every((l) => l.refundedQuantity === l.quantity))).toBe(true);
  });

  it("gives Erin an attempted delivery and stale tracking", async () => {
    const orders = await ordersOf("erin");
    expect(orders.some((s) => latestStatus(s) === "ATTEMPTED_DELIVERY")).toBe(true);
    expect(orders.some((s) => stale(s) && delivered(s).length === 0)).toBe(true);
  });

  it("gives Frank a partly fulfilled order and a cancelled one", async () => {
    const orders = await ordersOf("frank");
    expect(orders.some((s) => s.fulfillmentStatus === "PARTIALLY_FULFILLED")).toBe(true);
    expect(orders.some((s) => s.cancelledAt !== null)).toBe(true);
  });

  it("holds a partly refunded, an out-for-delivery, a spare unfulfilled and an address-less unfulfilled order", async () => {
    const all = await Promise.all(demoStore.orders.map((o) => store.buildSnapshot(o.id)));
    expect(all.some((s) => s.financialStatus === "PARTIALLY_REFUNDED")).toBe(true);
    expect(all.some((s) => latestStatus(s) === "OUT_FOR_DELIVERY")).toBe(true);
    expect(all.some((s) => s.fulfillmentStatus === "UNFULFILLED" && s.shippingAddress === null)).toBe(true);
    const spare = demoStore.orders.find((o) => o.key === "spare-unfulfilled");
    expect(await store.buildSnapshot(spare!.id)).toMatchObject({ fulfillmentStatus: "UNFULFILLED", cancelledAt: null });
  });

  it("names the orders #5001 up", () => {
    expect(demoStore.orders.map((o) => o.name)).toEqual(demoStore.orders.map((_, i) => `#${5001 + i}`));
  });

  it("keeps an order's local processed time across a DST change", async () => {
    // 45 days before 10 November 2026 is 26 September, still on daylight time.
    const autumn = createFakeStore({ now: new Date("2026-11-10T15:00:00Z"), timeZone: ZONE });
    const dan = demoStore.orders.find((o) => o.key === "dan-outside-window")!;
    expect((await autumn.buildSnapshot(dan.id)).processedAt).toBe("2026-09-26T14:40:00Z");
  });
});

/** The committed definition with one change applied, for rule tests. */
const changed = (edit: (d: DemoStore) => void): DemoStore => {
  const copy = structuredClone(demoStore);
  edit(copy);
  return copy;
};
const order = (d: DemoStore, key: string) => d.orders.find((o) => o.key === key)!;
const rejection = (d: DemoStore): string => {
  const result = demoStoreSchema.safeParse(d);
  return result.success ? "accepted" : result.error.issues.map((i) => i.message).join("\n");
};

describe("demo store rules", () => {
  it("accepts the committed definition", () => {
    expect(rejection(demoStore)).toBe("accepted");
  });

  it("rejects two orders for one customer less than 24 hours apart by processedAt", () => {
    const d = changed((d) => {
      const a = order(d, "bob-two-mugs");
      const b = order(d, "bob-in-transit");
      b.processedDaysAgo = a.processedDaysAgo - 1;
      a.processedTime = "23:59";
      b.processedTime = "00:30";
    });
    expect(rejection(d)).toMatch(/bob-two-mugs.*bob-in-transit|bob-in-transit.*bob-two-mugs/);
  });

  it("rejects an order delivered within one day of the refund window's edge", () => {
    const d = changed((d) => {
      const f = order(d, "dan-outside-window").fulfillments![0]!;
      f.delivered = { daysAgo: 31, time: "14:05" };
      f.events.at(-1)!.at = { daysAgo: 31, time: "14:05" };
    });
    expect(rejection(d)).toMatch(/dan-outside-window.*refund window/);
  });

  it("rejects an order processed within one day of the lookup window's edge", () => {
    const d = changed((d) => {
      order(d, "alice-in-transit").processedDaysAgo = 59;
    });
    expect(rejection(d)).toMatch(/alice-in-transit.*lookup window/);
  });

  it("rejects tracking last updated within one day of the stale-tracking edge", () => {
    const d = changed((d) => {
      order(d, "erin-stale").fulfillments![0]!.events.at(-1)!.at = { daysAgo: 8, time: "05:55" };
    });
    expect(rejection(d)).toMatch(/erin-stale.*stale tracking/);
  });

  it("rejects a date with no fixed local time", () => {
    const d = changed((d) => {
      delete order(d, "carol-cancel").processedTime;
    });
    expect(rejection(d)).toMatch(/carol-cancel.*local time/);
  });

  it("rejects a line item that does not require shipping", () => {
    const d = changed((d) => {
      order(d, "carol-cancel").lineItems[0]!.requiresShipping = false;
    });
    expect(rejection(d)).toMatch(/carol-cancel.*shipping/);
  });

  it("rejects a line item that is not a catalogue item at its price", () => {
    const d = changed((d) => {
      order(d, "carol-cancel").lineItems[0]!.unitPrice = "1.0";
    });
    expect(rejection(d)).toMatch(/carol-cancel.*catalogue/);
  });

  it("rejects a US address without a state code", () => {
    const d = changed((d) => {
      order(d, "carol-cancel").shippingAddress!.provinceCode = "Illinois";
    });
    expect(rejection(d)).toMatch(/carol-cancel.*state code/);
  });

  it("rejects a carrier other than Parcelway", () => {
    const d = changed((d) => {
      order(d, "alice-in-transit").fulfillments![0]!.carrier = "UPS";
    });
    expect(rejection(d)).toMatch(/alice-in-transit.*Parcelway/);
  });

  it("rejects a tracking number that does not start with PW and the order number", () => {
    const d = changed((d) => {
      order(d, "alice-in-transit").fulfillments![0]!.trackingNumber = "1Z999AA10123456784";
    });
    expect(rejection(d)).toMatch(/alice-in-transit.*PW5001/);
  });

  it("rejects a tracking URL outside example.com", () => {
    const d = changed((d) => {
      order(d, "alice-in-transit").fulfillments![0]!.trackingUrl = "https://parcelway.com/track/PW500101";
    });
    expect(rejection(d)).toMatch(/alice-in-transit.*example\.com/);
  });

  it("rejects two orders with one key", () => {
    const d = changed((d) => {
      order(d, "carol-cancel").key = "alice-in-transit";
    });
    expect(rejection(d)).toMatch(/alice-in-transit.*more than once/);
  });

  it("rejects an order for a customer who is not in the definition", () => {
    const d = changed((d) => {
      order(d, "carol-cancel").emailTag = "zoe";
    });
    expect(rejection(d)).toMatch(/carol-cancel.*zoe/);
  });
});
