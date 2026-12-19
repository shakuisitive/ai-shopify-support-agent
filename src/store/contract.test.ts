import { describe, expect, it } from "vitest";
import type { SharedOrder } from "../evals/orders";
import { StoreError } from "./errors";
import { createFakeStore } from "./fake";
import { placeholderOrders } from "./testing/placeholder-orders";
import type { Store } from "./snapshot";
import { createShopifyClient } from "./shopify/client";
import { createShopifyStore } from "./shopify/store";
import lookupByName from "./shopify/fixtures/lookup-by-name.json";
import orderUnfulfilled from "./shopify/fixtures/order-unfulfilled.json";
import lookupByEmail from "./shopify/fixtures/lookup-by-email.json";
import searchByEmailSynthetic from "./shopify/fixtures/search-by-email.synthetic.json";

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

const emailOrder = (n: number, id: string, email: string, daysAgo: number): SharedOrder => ({
  ...fixtureOrder,
  id: `gid://shopify/Order/${id}`,
  name: `#${n}`,
  email,
  processedDaysAgo: daysAgo,
});

const emailOrders = [
  emailOrder(5902, "19092573192402", "ana.example@example.com", 10),
  emailOrder(5903, "19092573192400", "Ana.Example@Example.com", 1),
  emailOrder(5904, "19092573192401", "ana.example+promo@example.com", 2),
];

interface StoreOptions {
  emailLookupLimit?: number;
}

function fakeStore(opts: StoreOptions = {}): Store {
  return createFakeStore({
    now: new Date("2026-12-17T00:03:44Z"),
    extraOrders: [fixtureOrder, ...emailOrders],
    ...opts,
  });
}

// #5901 is the real recording of an exact-match `email:` search. The other
// orders (+tag, mixed case, older) are hand-made: those near-miss shapes are
// synthetic, not recorded.
const emailSearches: Record<string, unknown[]> = {
  [`email:"ana.example@example.com"`]: [
    ...searchByEmailSynthetic.body.data.orders.nodes,
    ...lookupByEmail.body.data.orders.nodes,
  ],
  [`email:"ana.example+promo@example.com"`]: searchByEmailSynthetic.body.data.orders.nodes,
  [`email:"nobody@example.com"`]: [],
};

/** Serves recorded responses through the injected transport. No network. */
function recordedStore(opts: StoreOptions = {}): Store {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: { query?: string; id?: string };
    };
    if (query.includes("orders(") && variables.query?.startsWith("email:")) {
      // The store must send the real query shape and the quoted, normalised address.
      expect(query).toContain("first: 50");
      expect(query).toContain("sortKey: PROCESSED_AT");
      expect(query).toContain("reverse: true");
      const nodes = emailSearches[variables.query];
      if (!nodes) throw new Error(`unexpected email search variable: ${variables.query}`);
      return json({ data: { orders: { nodes } } });
    }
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
  return createShopifyStore(client, opts);
}

describe.each<[string, (opts?: StoreOptions) => Store]>([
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

  describe("findOrdersByEmail", () => {
    const ref = (n: number, id: string, email: string, processedAt: string) => ({
      id: `gid://shopify/Order/${id}`,
      name: `#${n}`,
      email,
      processedAt,
    });
    const ana = ref(5901, "19092573192379", "ana.example@example.com", "2026-12-14T00:03:44Z");
    const anaUpper = ref(5903, "19092573192400", "Ana.Example@Example.com", "2026-12-16T00:03:44Z");
    const anaOld = ref(5902, "19092573192402", "ana.example@example.com", "2026-12-07T00:03:44Z");
    const promo = ref(5904, "19092573192401", "ana.example+promo@example.com", "2026-12-15T00:03:44Z");

    it("finds exact matches, newest first", async () => {
      expect(await make().findOrdersByEmail("ana.example@example.com")).toEqual([anaUpper, ana, anaOld]);
    });

    it("keeps +tag addresses separate in both directions", async () => {
      const store = make();
      expect(await store.findOrdersByEmail("ana.example+promo@example.com")).toEqual([promo]);
      expect(await store.findOrdersByEmail("ana.example@example.com")).not.toContainEqual(promo);
    });

    it("ignores case and surrounding whitespace in the input", async () => {
      expect(await make().findOrdersByEmail("  ANA.Example@example.COM \n")).toEqual([anaUpper, ana, anaOld]);
    });

    it("returns nothing for a blank address", async () => {
      expect(await make().findOrdersByEmail("   ")).toEqual([]);
    });

    it("returns nothing when there are no orders", async () => {
      expect(await make().findOrdersByEmail("nobody@example.com")).toEqual([]);
    });

    it("returns at most the configured limit, keeping the newest", async () => {
      expect(await make({ emailLookupLimit: 2 }).findOrdersByEmail("ana.example@example.com")).toEqual([
        anaUpper,
        ana,
      ]);
    });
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
    const store = createFakeStore({ now: new Date(), extraOrders: placeholderOrders, unreachable: { buildSnapshot: true } });
    await expect(store.buildSnapshot("gid://shopify/Order/1001")).rejects.toMatchObject({
      detail: { kind: "unreachable" },
    });
  });

  it("serves the orders it is given", async () => {
    const store = createFakeStore({ now: new Date("2026-12-14T00:00:00Z"), extraOrders: placeholderOrders });
    const refs = await store.findOrdersByNumber("#1001");
    expect(refs).toHaveLength(1);
  });

  it("gives a demo customer's order the eval stand-in address for its tag", async () => {
    const { email: _email, ...rest } = fixtureOrder;
    const store = createFakeStore({ now: new Date("2026-12-14T00:00:00Z"), extraOrders: [{ ...rest, emailTag: "alice" }] });
    const [ref] = await store.findOrdersByEmail("shopper+alice@example.test");
    expect(ref).toMatchObject({ id: fixtureOrder.id, email: "shopper+alice@example.test" });
    expect((await store.buildSnapshot(fixtureOrder.id)).email).toBe("shopper+alice@example.test");
  });

  it("rejects an extra order with neither an email tag nor an email", () => {
    const { email: _email, ...rest } = fixtureOrder;
    expect(() => createFakeStore({ now: new Date(), extraOrders: [rest as SharedOrder] })).toThrow();
  });
});
