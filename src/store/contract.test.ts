import { describe, expect, it } from "vitest";
import type { SharedOrder } from "../evals/orders";
import { StoreError } from "./errors";
import { createFakeStore } from "./fake";
import type { Store } from "./snapshot";
import { createShopifyClient } from "./shopify/client";
import { createShopifyStore } from "./shopify/store";
import lookupByName from "./shopify/fixtures/lookup-by-name.json";
import orderUnfulfilled from "./shopify/fixtures/order-unfulfilled.json";

const ORDER_ID = "gid://shopify/Order/19092573192379";

// The same order, written by hand for the fake. The recorded responses are
// the independent source for the real implementation.
const fixtureOrder: SharedOrder = {
  id: ORDER_ID,
  name: "#5901",
  email: "ana.example@example.com",
  customerFirstName: "Ana",
  processedDaysAgo: 3,
  currency: "PKR",
  lineItems: [
    { id: "gid://shopify/LineItem/51134660870331", title: "Canvas Tote", quantity: 1 },
    { id: "gid://shopify/LineItem/51134660903099", title: "Ceramic Mug", quantity: 2 },
  ],
  total: "61.0",
  totalRefunded: "0.0",
};

function fakeStore(): Store {
  return createFakeStore({ now: new Date("2026-12-17T00:03:44Z"), extraOrders: [fixtureOrder] });
}

/** Serves recorded responses through the injected transport. No network. */
function recordedStore(): Store {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: { query?: string; id?: string };
    };
    if (query.includes("orders(")) {
      const hit = variables.query === "name:#5901";
      return json({ data: { orders: { nodes: hit ? lookupByName.body.data.orders.nodes : [] } } });
    }
    if (variables.id === ORDER_ID) return json({ data: orderUnfulfilled.body.data });
    return json({ data: { order: null } });
  };
  const client = createShopifyClient(
    { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
    transport,
  );
  return createShopifyStore(client);
}

describe.each([
  ["in-memory fake", fakeStore],
  ["real Shopify (recorded responses)", recordedStore],
])("store contract: %s", (_label, make) => {
  it.each(["#5901", "5901", "order 5901", "Order #5901"])("finds the order from %j", async (text) => {
    const refs = await make().findOrdersByNumber(text);
    expect(refs).toEqual([
      { id: ORDER_ID, name: "#5901", email: "ana.example@example.com", processedAt: "2026-12-14T00:03:44Z" },
    ]);
  });

  it("returns nothing for an unknown number or junk", async () => {
    const store = make();
    expect(await store.findOrdersByNumber("order 5999")).toEqual([]);
    expect(await store.findOrdersByNumber("where is my parcel")).toEqual([]);
  });

  it("builds a minimal snapshot", async () => {
    const snapshot = await make().buildSnapshot(ORDER_ID);
    expect(snapshot).toEqual({
      schemaVersion: 1,
      orderId: ORDER_ID,
      name: "#5901",
      email: "ana.example@example.com",
      customerFirstName: "Ana",
      processedAt: "2026-12-14T00:03:44Z",
      currency: "PKR",
      lineItems: [
        { id: "gid://shopify/LineItem/51134660870331", title: "Canvas Tote", quantity: 1 },
        { id: "gid://shopify/LineItem/51134660903099", title: "Ceramic Mug", quantity: 2 },
      ],
      totals: {
        orderTotal: { amount: "61.0", currencyCode: "PKR" },
        totalRefunded: { amount: "0.0", currencyCode: "PKR" },
      },
    });
    const text = JSON.stringify(snapshot);
    for (const banned of ['"tags"', "seed:", '"test"', "shippingAddress", "phone"]) expect(text).not.toContain(banned);
  });

  it("reports not_found for an unknown order id", async () => {
    await expect(make().buildSnapshot("gid://shopify/Order/1")).rejects.toMatchObject({
      detail: { kind: "not_found" },
    });
  });
});

describe("fake faults", () => {
  it("fails an operation as unreachable on request", async () => {
    const store = createFakeStore({ now: new Date(), unreachable: { findOrdersByNumber: true } });
    const err = await store.findOrdersByNumber("#1001").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(err).toMatchObject({ detail: { kind: "unreachable" } });
  });

  it("fails buildSnapshot as unreachable on request", async () => {
    const store = createFakeStore({ now: new Date(), unreachable: { buildSnapshot: true } });
    await expect(store.buildSnapshot("gid://shopify/Order/1001")).rejects.toMatchObject({
      detail: { kind: "unreachable" },
    });
  });

  it("serves the shared orders", async () => {
    const refs = await createFakeStore({ now: new Date("2026-12-14T00:00:00Z") }).findOrdersByNumber("#1001");
    expect(refs).toHaveLength(1);
  });
});
