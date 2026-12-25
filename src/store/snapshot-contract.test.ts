import { describe, expect, it } from "vitest";
import type { DayOffset, SharedOrder } from "../evals/orders";
import { createFakeStore } from "./fake";
import { snapshotSchema, type Snapshot, type Store } from "./snapshot";
import { createShopifyClient } from "./shopify/client";
import { createShopifyStore } from "./shopify/store";
import { states, type State } from "./testing/snapshot-states";

const DAY = 86_400_000;
/** Fewest days between each state's processedAt and the fake's `now`. */
const MIN_AGE_DAYS = 3;

/**
 * Whole days from processedAt to a `now` no earlier than any time on the order, since the fake
 * dates everything back from `now` and a seeded order's fulfillments and refunds carry the
 * time the seed ran, which can be weeks after the order was placed.
 */
function ageDays(s: Snapshot): number {
  const times = [
    s.cancelledAt, ...s.refunds.map((r) => r.createdAt),
    ...s.fulfillments.flatMap((f) => [f.createdAt, f.deliveredAt, ...f.events.map((e) => e.happenedAt)]),
  ].filter((t): t is string => t !== null);
  const latest = Math.max(...times.map((t) => Date.parse(t)), Date.parse(s.processedAt));
  return Math.max(MIN_AGE_DAYS, Math.ceil((latest - Date.parse(s.processedAt)) / DAY));
}

/** Whole UTC days before `now` and the UTC time of day, which the fake reads back in UTC. */
function offsetOf(iso: string, now: Date): DayOffset {
  const day = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const when = new Date(iso);
  return { daysAgo: Math.round((day(now) - day(when)) / DAY), time: when.toISOString().slice(11, 19) };
}

/** A fake-store order that should produce the expected snapshot. */
function orderFor(s: Snapshot, now: Date): SharedOrder {
  return {
    id: s.orderId,
    name: s.name,
    email: s.email ?? "",
    customerFirstName: s.customerFirstName ?? "",
    processedDaysAgo: ageDays(s),
    currency: s.currency,
    lineItems: s.lineItems,
    total: s.totals.orderTotal.amount,
    totalRefunded: s.totals.totalRefunded.amount,
    fulfillmentStatus: s.fulfillmentStatus,
    financialStatus: s.financialStatus,
    returnStatus: s.returnStatus,
    cancelled: s.cancelledAt === null ? null : offsetOf(s.cancelledAt, now),
    cancelReason: s.cancelReason,
    refunds: s.refunds.map(({ createdAt, ...r }) => ({ ...r, at: offsetOf(createdAt, now) })),
    shippingAddress: s.shippingAddress,
    fulfillments: s.fulfillments.map(({ createdAt, deliveredAt, events, ...f }) => ({
      ...f,
      created: offsetOf(createdAt, now),
      delivered: deliveredAt === null ? null : offsetOf(deliveredAt, now),
      events: events.map(({ happenedAt, ...e }) => ({ ...e, at: offsetOf(happenedAt, now) })),
    })),
  };
}

function fakeFor(state: State): Store {
  // Fixed so each order's age is a whole number of days.
  const now = new Date(Date.parse(state.expected.processedAt) + ageDays(state.expected) * DAY);
  return createFakeStore({ now, timeZone: "UTC", extraOrders: [orderFor(state.expected, now)] });
}

function recordedFor(state: State, seenQueries: string[] = []): Store {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: { id?: string } };
    seenQueries.push(query);
    if (variables.id === state.expected.orderId) return json({ data: state.fixture.body.data });
    return json({ data: { order: null } });
  };
  const client = createShopifyClient(
    { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
    transport,
  );
  return createShopifyStore(client);
}

describe.each<[string, (s: State) => Store]>([
  ["in-memory fake", fakeFor],
  ["real Shopify (recorded responses)", recordedFor],
])("snapshot contract: %s", (_label, make) => {
  it.each(states)("builds the full snapshot of an order that is $label", async (state) => {
    const snapshot = await make(state).buildSnapshot(state.expected.orderId);
    expect(snapshot).toEqual(state.expected);
    expect(snapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it.each(states)("holds no excluded data for an order that is $label", async (state) => {
    const text = JSON.stringify(await make(state).buildSnapshot(state.expected.orderId));
    for (const banned of ['"tags"', "seed:", '"test"', "phone", "billing", "paymentDetails"]) {
      expect(text).not.toContain(banned);
    }
  });
});

// Every field name the mapper in shopify/store.ts reads from the order node.
const fieldsTheMapperReads = [
  "id", "name", "email", "processedAt", "currencyCode",
  "displayFulfillmentStatus", "displayFinancialStatus", "returnStatus", "cancelledAt", "cancelReason",
  "customer", "firstName",
  "lineItems", "title", "quantity", "unfulfilledQuantity", "refundableQuantity",
  "totalPriceSet", "totalRefundedSet", "shopMoney", "amount", "currencyCode",
  "refunds", "createdAt", "note",
  "shippingAddress", "lastName", "address1", "address2", "city", "province", "provinceCode", "zip", "country", "countryCodeV2",
  "fulfillments", "createdAt", "status", "displayStatus", "estimatedDeliveryAt", "deliveredAt",
  "trackingInfo", "company", "number", "url",
  "events", "nodes", "happenedAt", "message",
];

describe("the snapshot query sent by the real implementation", () => {
  it("requests every field the mapping reads", async () => {
    const seen: string[] = [];
    const state = states[0]!;
    await recordedFor(state, seen).buildSnapshot(state.expected.orderId);
    const query = seen.find((q) => q.includes("order(id")) ?? "";
    const missing = fieldsTheMapperReads.filter((f) => !new RegExp(`\\b${f}\\b`).test(query));
    expect(missing).toEqual([]);
  });
});
