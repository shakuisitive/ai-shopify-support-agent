import { describe, expect, it } from "vitest";
import type { SharedOrder } from "../evals/orders";
import { createFakeStore } from "./fake";
import { snapshotSchema, type Snapshot, type Store } from "./snapshot";
import { createShopifyClient } from "./shopify/client";
import { createShopifyStore } from "./shopify/store";
import { states, type State } from "./testing/snapshot-states";

const DAY = 86_400_000;

/** A fake-store order that should produce the expected snapshot. */
function orderFor(s: Snapshot, now: Date): SharedOrder {
  return {
    id: s.orderId,
    name: s.name,
    email: s.email ?? "",
    customerFirstName: s.customerFirstName ?? "",
    processedDaysAgo: Math.round((now.getTime() - Date.parse(s.processedAt)) / DAY),
    currency: s.currency,
    lineItems: s.lineItems,
    total: s.totals.orderTotal.amount,
    totalRefunded: s.totals.totalRefunded.amount,
    fulfillmentStatus: s.fulfillmentStatus,
    financialStatus: s.financialStatus,
    returnStatus: s.returnStatus,
    cancelledAt: s.cancelledAt,
    cancelReason: s.cancelReason,
    refunds: s.refunds,
    shippingAddress: s.shippingAddress,
    fulfillments: s.fulfillments,
  };
}

function fakeFor(state: State): Store {
  // Fixed so each order's age is a whole number of days.
  const now = new Date(Date.parse(state.expected.processedAt) + 3 * DAY);
  return createFakeStore({ now, extraOrders: [orderFor(state.expected, now)] });
}

function recordedFor(state: State): Store {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { variables } = JSON.parse(String(init?.body)) as { variables: { id?: string } };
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
