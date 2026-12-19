import { describe, expect, it } from "vitest";
import { StoreError } from "../store/errors";
import type { SeedClient, SeedOrderRef } from "../store/shopify/seed";
import { demoStore } from "./orders";
import { customerEmails, seed, type SeedDeps } from "./seed";

// 10:00 in New York on the seed day.
const START = Date.parse("2026-12-20T15:00:00Z");

interface Call {
  op: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: any[];
}

interface StoredOrder extends SeedOrderRef {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input: Record<string, any>;
  /** When Shopify's order search starts finding it. */
  searchableAt: number;
}

/**
 * A dev store in memory behind the SeedClient interface, with a clock that only sleeping moves.
 * `faults` makes the nth orderCreate (1-based) fail: throttled before creating, or unclear after.
 * `searchLagMs` keeps a new order out of search results for a while, as Shopify indexes orders later.
 */
function devStore(
  opts: { faults?: Record<number, "throttled" | "unclear">; nameSearch?: boolean; searchLagMs?: number } = {},
) {
  const calls: Call[] = [];
  const orders: StoredOrder[] = [];
  const createdAt: number[] = [];
  let time = START;
  let creates = 0;
  let nextId = 1;
  const searchable = () => orders.filter((o) => o.searchableAt <= time);

  const client: SeedClient = {
    async orderCreate(order, options) {
      calls.push({ op: "orderCreate", args: [order, options] });
      createdAt.push(time);
      creates += 1;
      const fault = opts.faults?.[creates];
      if (fault === "throttled") throw new StoreError({ kind: "throttled", retryAfterMs: 2_000 });
      const id = `gid://shopify/Order/${9000 + nextId}`;
      // Shopify keeps a custom name when given one, and numbers the order itself otherwise.
      const name = typeof order.name === "string" ? order.name : `#${1000 + nextId}`;
      nextId += 1;
      orders.push({ id, name, tags: order.tags as string[], input: order, searchableAt: time + (opts.searchLagMs ?? 0) });
      if (fault === "unclear") throw new StoreError({ kind: "unclear", message: "timeout" });
      return { id, name };
    },
    async fulfillmentCreate(f) {
      calls.push({ op: "fulfillmentCreate", args: [f] });
      return { id: "gid://shopify/Fulfillment/1" };
    },
    async fulfillmentEventCreate(e) {
      calls.push({ op: "fulfillmentEventCreate", args: [e] });
      return { id: "gid://shopify/FulfillmentEvent/1" };
    },
    async fulfillmentOrders(orderId) {
      calls.push({ op: "fulfillmentOrders", args: [orderId] });
      return [];
    },
    async orderDelete(orderId) {
      calls.push({ op: "orderDelete", args: [orderId] });
    },
    async findBySeedTag(tag) {
      calls.push({ op: "findBySeedTag", args: [tag] });
      return searchable().filter((o) => o.tags.includes(tag)).map(({ id, name, tags }) => ({ id, name, tags }));
    },
  };

  const deps: SeedDeps = {
    client,
    store: {
      async findOrdersByNumber(raw) {
        calls.push({ op: "findOrdersByNumber", args: [raw] });
        if (opts.nameSearch === false) return [];
        return searchable().filter((o) => o.name === raw).map((o) => ({ id: o.id, name: o.name, email: null, processedAt: "" }));
      },
    },
    clock: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    definition: demoStore,
    emails: customerEmails("demo.base", demoStore.customers),
    timeZone: "America/New_York",
    log: () => {},
  };

  const createsOf = (key: string) =>
    calls.filter((c) => c.op === "orderCreate" && (c.args[0].tags as string[]).includes(`seed:${key}`));

  return { deps, calls, orders, createdAt, createsOf };
}

const keys = demoStore.orders.map((o) => o.key);

describe("seed: missing orders", () => {
  it("creates every definition order once, and a second seed creates nothing", async () => {
    const store = devStore();
    await seed(store.deps);
    expect(store.orders.map((o) => o.tags)).toEqual(keys.map((k) => [`seed:${k}`]));

    const before = store.calls.length;
    const second = await seed(store.deps);
    expect(store.calls.slice(before).filter((c) => c.op === "orderCreate")).toEqual([]);
    expect(second.created).toEqual([]);
    expect(store.orders).toHaveLength(keys.length);
  });

  it("creates a test order paid by a manual sale, backdated, custom-named, shipped to a US address, with stock untouched", async () => {
    const store = devStore();
    await seed(store.deps);
    const [call] = store.createsOf("bob-two-mugs");
    expect(call!.args[0]).toEqual({
      name: "#5002",
      email: "demo.base+bob@gmail.com",
      test: true,
      currency: "USD",
      processedAt: "2026-12-11T16:05:00Z",
      tags: ["seed:bob-two-mugs"],
      customer: { toUpsert: { email: "demo.base+bob@gmail.com", firstName: "Bob", lastName: "Turner" } },
      lineItems: [
        { title: "Ceramic Mug", quantity: 2, requiresShipping: true, priceSet: { shopMoney: { amount: "18.0", currencyCode: "USD" } } },
        { title: "Linen Apron", quantity: 1, requiresShipping: true, priceSet: { shopMoney: { amount: "32.0", currencyCode: "USD" } } },
      ],
      transactions: [
        {
          kind: "SALE",
          status: "SUCCESS",
          gateway: "manual",
          processedAt: "2026-12-11T16:05:00Z",
          amountSet: { shopMoney: { amount: "68.0", currencyCode: "USD" } },
        },
      ],
      shippingAddress: {
        firstName: "Bob",
        lastName: "Turner",
        address1: "2207 Larkspur Lane",
        address2: null,
        city: "Sacramento",
        provinceCode: "CA",
        zip: "95818",
        countryCode: "US",
      },
    });
    expect(call!.args[1]).toEqual({ inventoryBehaviour: "BYPASS" });
  });

  it("creates the order without a shipping address with none", async () => {
    const store = devStore();
    await seed(store.deps);
    expect(store.createsOf("no-shipping-address")[0]!.args[0]).not.toHaveProperty("shippingAddress");
  });

  it("makes at most 5 order creates in any minute", async () => {
    const store = devStore();
    await seed(store.deps);
    expect(store.createdAt).toHaveLength(keys.length);
    for (const [i, t] of store.createdAt.entries()) {
      const sixth = store.createdAt[i + 5];
      if (sixth !== undefined) expect(sixth - t).toBeGreaterThanOrEqual(60_000);
    }
  });

  it("dates every order from the clock reading at the start, however long the throttling takes", async () => {
    const store = devStore();
    await seed(store.deps);
    // The last order is created minutes after the start; it is still 1 day before the seed day at 16:20.
    expect(store.createsOf("spare-unfulfilled")[0]!.args[0].processedAt).toBe("2026-12-19T21:20:00Z");
  });

  it("finds an order whose create failed unclearly but went through by its tag, and does not create it again", async () => {
    const store = devStore({ faults: { 2: "unclear" } });
    const result = await seed(store.deps);
    expect(store.createsOf("bob-two-mugs")).toHaveLength(1);
    expect(store.orders.filter((o) => o.tags.includes("seed:bob-two-mugs"))).toHaveLength(1);
    expect(store.orders).toHaveLength(keys.length);
    expect(result.created).toContain("bob-two-mugs");
    const failedAt = store.calls.findIndex((c) => c.op === "orderCreate" && c.args[0].tags[0] === "seed:bob-two-mugs");
    const next = store.calls.slice(failedAt + 1).find((c) => c.op === "orderCreate" || c.op === "findBySeedTag");
    expect(next).toEqual({ op: "findBySeedTag", args: ["seed:bob-two-mugs"] });
  });

  it("does not duplicate an order whose unclear create went through but search finds only some seconds later", async () => {
    const store = devStore({ faults: { 2: "unclear" }, searchLagMs: 8_000 });
    await seed(store.deps);
    expect(store.orders.filter((o) => o.tags.includes("seed:bob-two-mugs"))).toHaveLength(1);
  });

  it("waits out a throttled create, re-reads by tag, then creates the order once", async () => {
    const store = devStore({ faults: { 1: "throttled" } });
    await seed(store.deps);
    const [first, second] = store.createsOf("alice-in-transit").map((c) => store.calls.indexOf(c));
    expect(second).toBeDefined();
    expect(store.calls.slice(first! + 1, second)).toContainEqual({ op: "findBySeedTag", args: ["seed:alice-in-transit"] });
    expect(store.createdAt[1]! - store.createdAt[0]!).toBeGreaterThanOrEqual(2_000);
    expect(store.orders.filter((o) => o.tags.includes("seed:alice-in-transit"))).toHaveLength(1);
  });

  it("stops on an order whose create keeps failing, naming the order", async () => {
    const store = devStore({ faults: { 1: "throttled", 2: "throttled", 3: "throttled", 4: "throttled" } });
    await expect(seed(store.deps)).rejects.toThrow(/alice-in-transit/);
    expect(store.orders).toHaveLength(0);
  });

  it("keeps custom names when a lookup of the first order's name finds it", async () => {
    const store = devStore();
    const result = await seed(store.deps);
    expect(result.customNames).toBe(true);
    expect(result.names["frank-cancelled"]).toBe("#5014");
  });

  it("keeps custom names when search finds the first order only some seconds after its create", async () => {
    const store = devStore({ searchLagMs: 8_000 });
    const result = await seed(store.deps);
    expect(result.customNames).toBe(true);
    expect(store.createsOf("bob-two-mugs")[0]!.args[0].name).toBe("#5002");
  });

  it("drops custom names and maps keys to Shopify's names when the first order's name finds nothing", async () => {
    const store = devStore({ nameSearch: false });
    const result = await seed(store.deps);
    expect(result.customNames).toBe(false);
    const later = store.calls.filter((c) => c.op === "orderCreate").slice(1);
    expect(later).toHaveLength(keys.length - 1);
    for (const c of later) expect(c.args[0]).not.toHaveProperty("name");
    expect(result.names["alice-in-transit"]).toBe("#5001");
    expect(result.names["bob-two-mugs"]).toBe("#1002");
  });

  it("turns no notification flag on in any call, faults included", async () => {
    const store = devStore({ faults: { 1: "throttled", 3: "unclear" } });
    await seed(store.deps);
    const flagsOn = (value: unknown): string[] => {
      if (Array.isArray(value)) return value.flatMap(flagsOn);
      if (value === null || typeof value !== "object") return [];
      return Object.entries(value).flatMap(([k, v]) =>
        /^(sendReceipt|sendFulfillmentReceipt|notifyCustomer)$/.test(k) && v !== false ? [k] : flagsOn(v),
      );
    };
    expect(store.calls.length).toBeGreaterThan(keys.length);
    expect(store.calls.flatMap((c) => flagsOn(c.args))).toEqual([]);
  });

  it("logs order keys and names, never a customer address", async () => {
    const lines: string[] = [];
    const store = devStore({ faults: { 2: "throttled", 4: "unclear" }, nameSearch: false });
    await seed({ ...store.deps, log: (l) => lines.push(l) });
    expect(lines).toContain("created alice-in-transit #5001");
    expect(lines.join("\n")).not.toMatch(/@|demo\.base/);
  });

  it("builds each customer's address from the base and their tag", () => {
    expect(customerEmails("someone.x", [{ emailTag: "alice" }, { emailTag: "frank" }])).toEqual({
      alice: "someone.x+alice@gmail.com",
      frank: "someone.x+frank@gmail.com",
    });
  });
});
