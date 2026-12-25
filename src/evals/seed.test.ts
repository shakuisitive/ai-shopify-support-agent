import { describe, expect, it } from "vitest";
import { StoreError } from "../store/errors";
import { SeedGuardError, type SeedClient, type SeedOrderRef } from "../store/shopify/seed";
import type { Snapshot, SnapshotFulfillment } from "../store/snapshot";
import { demoStore } from "./orders";
import { customerEmails, seed, type SeedDeps } from "./seed";
import { resetSeed } from "./seed-reset";
import { verifySeed } from "./seed-verify";

// 10:00 in New York on the seed day.
const START = Date.parse("2026-12-20T15:00:00Z");

interface Call {
  op: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: any[];
}

/** throttled: refused before anything happens. unclear: done, then reported unclear. lost: reported unclear, never done. */
type Fault = "throttled" | "unclear" | "lost";
type FaultyWrite = "fulfillmentCreate" | "fulfillmentEventCreate" | "createRefund" | "startCancel";

interface StoredLine {
  id: string;
  title: string;
  quantity: number;
  unitPrice: string;
  fulfilled: number;
  refunded: number;
}

interface StoredOrder extends SeedOrderRef {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input: Record<string, any>;
  /** When Shopify's order search starts finding it. */
  searchableAt: number;
  lines: StoredLine[];
  fulfillments: SnapshotFulfillment[];
  refunds: { id: string; note: string | null; amount: string }[];
  cancelledAt: string | null;
}

/** The state names Shopify fills in from a US address's province code. */
const STATE_NAMES: Record<string, string> = {
  NY: "New York",
  CA: "California",
  IL: "Illinois",
  TX: "Texas",
  WA: "Washington",
  MA: "Massachusetts",
};

const hundredths = (amount: string) => Math.round(Number(amount) * 100);
const money = (h: number) => (h / 100).toFixed(2).replace(/(\.\d)0$/, "$1");

/**
 * A dev store in memory behind the SeedClient interface and the store reader and writes, with a
 * clock that only sleeping moves.
 * `faults` makes the nth orderCreate (1-based) fail: throttled before creating, or unclear after.
 * `writeFaults` does the same for the nth call of a later write.
 * `searchLagMs` keeps a new order out of search results for a while, as Shopify indexes orders later.
 * `deleteRefused` names the orders, by key, whose delete returns a user error.
 */
function devStore(
  opts: {
    faults?: Record<number, "throttled" | "unclear">;
    writeFaults?: Partial<Record<FaultyWrite, Record<number, Fault>>>;
    nameSearch?: boolean;
    searchLagMs?: number;
    deleteRefused?: string[];
  } = {},
) {
  const calls: Call[] = [];
  const orders: StoredOrder[] = [];
  const createdAt: number[] = [];
  let time = START;
  let creates = 0;
  let nextId = 1;
  let nextChild = 1;
  const counts: Partial<Record<FaultyWrite, number>> = {};
  const idempotent = new Map<string, string>();
  const jobs = new Map<string, { orderId: string; refund: boolean; looks: number; startedAt: number }>();
  /** Shopify's cancel job finishes on its own a few seconds after it starts, looked at or not. */
  const JOB_MS = 3_000;
  const settleJobs = () => {
    for (const job of jobs.values()) {
      if (job.looks < 2 && time < job.startedAt + JOB_MS) continue;
      const o = orders.find((x) => x.id === job.orderId)!;
      if (o.cancelledAt) continue;
      o.cancelledAt = now();
      if (job.refund) {
        const total = o.lines.reduce((n, l) => n + l.quantity * hundredths(l.unitPrice), 0);
        const refunded = o.refunds.reduce((n, r) => n + hundredths(r.amount), 0);
        o.refunds.push({ id: `gid://shopify/Refund/${nextChild++}`, note: "Order canceled", amount: money(total - refunded) });
        // As Shopify does: every unshipped unit of a cancelled order is refunded with it.
        for (const l of o.lines) l.refunded = Math.max(l.refunded, l.quantity - l.fulfilled);
      }
    }
  };
  const searchable = () => orders.filter((o) => o.searchableAt <= time);
  const now = () => new Date(time).toISOString().replace(".000Z", "Z");
  const orderOf = (id: string) => {
    const o = orders.find((x) => x.id === id);
    if (!o) throw new StoreError({ kind: "not_found", what: "order" });
    return o;
  };

  /** Runs a write under its fault, if any: `apply` runs unless the fault stops it first. */
  function faulty<T>(op: FaultyWrite, apply: () => T): T {
    counts[op] = (counts[op] ?? 0) + 1;
    const fault = opts.writeFaults?.[op]?.[counts[op]];
    if (fault === "throttled") throw new StoreError({ kind: "throttled", retryAfterMs: 2_000 });
    if (fault === "lost") throw new StoreError({ kind: "unclear", message: "timeout" });
    const result = apply();
    if (fault === "unclear") throw new StoreError({ kind: "unclear", message: "timeout" });
    return result;
  }

  const fulfillmentStatus = (o: StoredOrder) => {
    const shipped = o.lines.reduce((n, l) => n + l.fulfilled, 0);
    // As recorded from Shopify: a cancelled order with nothing shipped has nothing left to fulfill.
    if (shipped === 0) return o.cancelledAt ? "FULFILLMENT_NOT_REQUIRED" : "UNFULFILLED";
    return o.lines.every((l) => l.fulfilled === l.quantity) ? "FULFILLED" : "PARTIALLY_FULFILLED";
  };

  const client: SeedClient = {
    async orderCreate(order, options) {
      calls.push({ op: "orderCreate", args: [order, options] });
      createdAt.push(time);
      creates += 1;
      const fault = opts.faults?.[creates];
      if (fault === "throttled") throw new StoreError({ kind: "throttled", retryAfterMs: 2_000 });
      const number = 9000 + nextId;
      const id = `gid://shopify/Order/${number}`;
      // Shopify keeps a custom name when given one, and numbers the order itself otherwise.
      const name = typeof order.name === "string" ? order.name : `#${1000 + nextId}`;
      nextId += 1;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const lines = (order.lineItems as any[]).map((l, i) => ({
        id: `gid://shopify/LineItem/${number}${i + 1}`,
        title: l.title,
        quantity: l.quantity,
        unitPrice: l.priceSet.shopMoney.amount,
        fulfilled: 0,
        refunded: 0,
      }));
      orders.push({
        id,
        name,
        tags: order.tags as string[],
        input: order,
        searchableAt: time + (opts.searchLagMs ?? 0),
        lines,
        fulfillments: [],
        refunds: [],
        cancelledAt: null,
      });
      if (fault === "unclear") throw new StoreError({ kind: "unclear", message: "timeout" });
      return { id, name };
    },
    async fulfillmentCreate(f) {
      calls.push({ op: "fulfillmentCreate", args: [f] });
      return faulty("fulfillmentCreate", () => {
        const id = `gid://shopify/Fulfillment/${nextChild++}`;
        let order: StoredOrder | undefined;
        for (const group of f.lineItemsByFulfillmentOrder) {
          order = orderOf(String(group.fulfillmentOrderId).replace("FulfillmentOrder", "Order"));
          for (const item of group.fulfillmentOrderLineItems as { id: string; quantity: number }[]) {
            const line = order.lines.find((l) => l.id === item.id.replace("FulfillmentOrderLineItem", "LineItem"))!;
            if (line.quantity - line.fulfilled < item.quantity) throw new StoreError({ kind: "user_error", errors: [{ message: "too many" }] });
            line.fulfilled += item.quantity;
          }
        }
        const tracking = f.trackingInfo as { company: string; number: string; url: string };
        order!.fulfillments.push({
          id,
          createdAt: now(),
          status: "SUCCESS",
          displayStatus: "FULFILLED",
          carrier: tracking.company,
          trackingNumber: tracking.number,
          trackingUrl: tracking.url,
          estimatedDeliveryAt: null,
          deliveredAt: null,
          events: [],
        });
        return { id };
      });
    },
    async fulfillmentEventCreate(e) {
      calls.push({ op: "fulfillmentEventCreate", args: [e] });
      return faulty("fulfillmentEventCreate", () => {
        const f = orders.flatMap((o) => o.fulfillments).find((x) => x.id === e.fulfillmentId)!;
        f.events.push({ status: e.status, happenedAt: e.happenedAt ?? now(), message: e.message ?? null });
        f.displayStatus = e.status;
        if (e.status === "DELIVERED") f.deliveredAt = e.happenedAt ?? now();
        return { id: `gid://shopify/FulfillmentEvent/${nextChild++}` };
      });
    },
    async fulfillmentOrders(orderId) {
      calls.push({ op: "fulfillmentOrders", args: [orderId] });
      const o = orderOf(orderId);
      const left = o.lines.some((l) => l.fulfilled < l.quantity);
      return [
        {
          id: orderId.replace("Order", "FulfillmentOrder"),
          status: left ? "OPEN" : "CLOSED",
          lineItems: o.lines.map((l) => ({
            id: l.id.replace("LineItem", "FulfillmentOrderLineItem"),
            lineItemId: l.id,
            title: l.title,
            totalQuantity: l.quantity,
            remainingQuantity: l.quantity - l.fulfilled,
          })),
        },
      ];
    },
    async orderDelete(orderId) {
      calls.push({ op: "orderDelete", args: [orderId] });
      const o = orderOf(orderId);
      // As the real seed client does: an order without a seed: tag is refused before anything is sent.
      if (!o.tags.some((t) => t.startsWith("seed:"))) throw new SeedGuardError(`refusing to delete ${orderId}: no seed: tag`);
      if (opts.deleteRefused?.some((key) => o.tags.includes(`seed:${key}`))) {
        throw new StoreError({ kind: "user_error", errors: [{ message: "Order cannot be deleted", field: ["orderId"] }] });
      }
      orders.splice(orders.indexOf(o), 1);
    },
    async findBySeedTag(tag) {
      calls.push({ op: "findBySeedTag", args: [tag] });
      return searchable().filter((o) => o.tags.includes(tag)).map(({ id, name, tags }) => ({ id, name, tags }));
    },
  };

  const store: SeedDeps["store"] = {
    async findOrdersByNumber(raw) {
      calls.push({ op: "findOrdersByNumber", args: [raw] });
      if (opts.nameSearch === false) return [];
      return searchable().filter((o) => o.name === raw).map((o) => ({ id: o.id, name: o.name, email: null, processedAt: "" }));
    },
    async buildSnapshot(orderId): Promise<Snapshot> {
      calls.push({ op: "buildSnapshot", args: [orderId] });
      settleJobs();
      const o = orderOf(orderId);
      const total = o.lines.reduce((n, l) => n + l.quantity * hundredths(l.unitPrice), 0);
      const refunded = o.refunds.reduce((n, r) => n + hundredths(r.amount), 0);
      return {
        schemaVersion: 1,
        orderId: o.id,
        name: o.name,
        email: o.input.email,
        customerFirstName: o.input.customer.toUpsert.firstName,
        processedAt: o.input.processedAt,
        currency: "USD",
        fulfillmentStatus: fulfillmentStatus(o),
        financialStatus: refunded === 0 ? "PAID" : refunded < total ? "PARTIALLY_REFUNDED" : "REFUNDED",
        returnStatus: "NO_RETURN",
        cancelledAt: o.cancelledAt,
        cancelReason: o.cancelledAt ? "CUSTOMER" : null,
        lineItems: o.lines.map((l) => ({
          id: l.id,
          title: l.title,
          quantity: l.quantity,
          fulfilledQuantity: l.fulfilled,
          refundedQuantity: l.refunded,
          unfulfilledQuantity: l.quantity - l.fulfilled,
        })),
        totals: {
          orderTotal: { amount: money(total), currencyCode: "USD" },
          totalRefunded: { amount: money(refunded), currencyCode: "USD" },
        },
        refunds: o.refunds.map((r) => ({ id: r.id, createdAt: now(), amount: { amount: r.amount, currencyCode: "USD" }, note: r.note })),
        shippingAddress: o.input.shippingAddress
          ? { ...o.input.shippingAddress, province: STATE_NAMES[o.input.shippingAddress.provinceCode]!, country: "United States" }
          : null,
        fulfillments: structuredClone(o.fulfillments),
      };
    },
    async previewRefund(orderId, lines) {
      calls.push({ op: "previewRefund", args: [orderId, lines] });
      const o = orderOf(orderId);
      if (lines === "whole_order") throw new Error("the seed previews named lines");
      const refundLineItems = lines.map((w) => {
        const l = o.lines.find((x) => x.id === w.lineItemId)!;
        return { lineItemId: l.id, title: l.title, quantity: Math.min(w.quantity, l.quantity - l.refunded) };
      });
      const total = refundLineItems.reduce((n, r) => n + r.quantity * hundredths(o.lines.find((l) => l.id === r.lineItemId)!.unitPrice), 0);
      const amount = { amount: money(total), currencyCode: "USD" };
      const parentId = `gid://shopify/OrderTransaction/${orderId.split("/").pop()}`;
      return { amount, refundLineItems, transactions: [{ kind: "SUGGESTED_REFUND", gateway: "manual", amount, parentId }] };
    },
  };

  const writes: SeedDeps["writes"] = {
    async createRefund(payload) {
      calls.push({ op: "createRefund", args: [payload] });
      return faulty("createRefund", () => {
        const { input, key } = payload.variables;
        const sent = JSON.stringify(input);
        const seen = idempotent.get(key);
        if (seen !== undefined) {
          if (seen !== sent) throw new StoreError({ kind: "user_error", errors: [{ message: "Idempotency key reused", field: null }] });
          return { refundId: "gid://shopify/Refund/same" };
        }
        idempotent.set(key, sent);
        const o = orderOf(input.orderId);
        for (const r of input.refundLineItems) o.lines.find((l) => l.id === r.lineItemId)!.refunded += r.quantity;
        const refundId = `gid://shopify/Refund/${nextChild++}`;
        o.refunds.push({ id: refundId, note: input.note, amount: money(input.transactions.reduce((n, t) => n + hundredths(t.amount), 0)) });
        return { refundId };
      });
    },
    async startCancel(payload) {
      calls.push({ op: "startCancel", args: [payload] });
      return faulty("startCancel", () => {
        settleJobs();
        const o = orderOf(payload.variables.orderId);
        if (o.cancelledAt) throw new StoreError({ kind: "user_error", errors: [{ message: "Order has already been cancelled" }] });
        const jobId = `gid://shopify/Job/${nextChild++}`;
        jobs.set(jobId, { orderId: o.id, refund: !!payload.variables.refundMethod, looks: 0, startedAt: time });
        return jobId;
      });
    },
    async pollJob(jobId) {
      calls.push({ op: "pollJob", args: [jobId] });
      const job = jobs.get(jobId)!;
      job.looks += 1;
      // Like Shopify's job, not done on the first look.
      settleJobs();
      return { done: !!orderOf(job.orderId).cancelledAt };
    },
  };

  const deps: SeedDeps = {
    client,
    store,
    writes,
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
  const orderByKey = (key: string) => orders.find((o) => o.tags.includes(`seed:${key}`))!;

  return { deps, calls, orders, createdAt, createsOf, orderByKey };
}

const keys = demoStore.orders.map((o) => o.key);
/** The writes that change the store after an order exists. */
const LATER_WRITES = ["fulfillmentCreate", "fulfillmentEventCreate", "createRefund", "startCancel"];

/** Each fulfillment's events as status and time. */
const eventsOf = (o: { fulfillments: SnapshotFulfillment[] }) => o.fulfillments.map((f) => f.events.map((e) => `${e.status} ${e.happenedAt}`));
/** How many events each of the order's fulfillments has in the definition. */
const definedEventCounts = (key: string) => (demoStore.orders.find((o) => o.key === key)!.fulfillments ?? []).map((f) => f.events.length);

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
    const store = devStore({
      faults: { 1: "throttled", 3: "unclear" },
      writeFaults: { fulfillmentCreate: { 2: "unclear" }, createRefund: { 1: "lost" }, startCancel: { 1: "lost" } },
    });
    await seed(store.deps);
    const flagsOn = (value: unknown): string[] => {
      if (Array.isArray(value)) return value.flatMap(flagsOn);
      if (value === null || typeof value !== "object") return [];
      return Object.entries(value).flatMap(([k, v]) =>
        /^(sendReceipt|sendFulfillmentReceipt|notifyCustomer|notify)$/.test(k) && v !== false ? [k] : flagsOn(v),
      );
    };
    for (const op of ["orderCreate", ...LATER_WRITES]) expect(store.calls.some((c) => c.op === op)).toBe(true);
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

describe("seed: order state", () => {
  it("ships an order with its Parcelway tracking and backdated tracking events", async () => {
    const store = devStore();
    await seed(store.deps);
    const alice = store.orderByKey("alice-in-transit");
    expect(alice.lines.map((l) => l.fulfilled)).toEqual([1]);
    expect(alice.fulfillments).toHaveLength(1);
    expect(alice.fulfillments[0]).toMatchObject({
      carrier: "Parcelway",
      trackingNumber: "PW500101",
      trackingUrl: "https://example.com/track/PW500101",
      events: [
        { status: "IN_TRANSIT", happenedAt: "2026-12-17T23:00:00Z", message: "Picked up by Parcelway" },
        { status: "IN_TRANSIT", happenedAt: "2026-12-19T11:45:00Z", message: "Departed regional hub" },
      ],
    });
  });

  it("delivers an order by a backdated DELIVERED event", async () => {
    const store = devStore();
    await seed(store.deps);
    const [f] = store.orderByKey("bob-two-mugs").fulfillments;
    expect(f!.deliveredAt).toBe("2026-12-15T18:20:00Z");
    expect(f!.displayStatus).toBe("DELIVERED");
  });

  it("ships only the fulfilled lines of a partly fulfilled order, and nothing of an unfulfilled one", async () => {
    const store = devStore();
    await seed(store.deps);
    expect(store.orderByKey("frank-partly-fulfilled").lines.map((l) => [l.title, l.fulfilled])).toEqual([
      ["Linen Apron", 1],
      ["Enamel Pin Set", 0],
    ]);
    expect(store.orderByKey("carol-cancel").fulfillments).toEqual([]);
  });

  it("refunds the defined lines through the executor's refund path, with notifications off and the defined note", async () => {
    const store = devStore();
    await seed(store.deps);
    const dan = store.orderByKey("dan-refunded");
    expect(dan.lines.map((l) => l.refunded)).toEqual([1]);
    expect(dan.refunds).toEqual([{ id: expect.any(String), note: "Mug arrived cracked", amount: "18.0" }]);
    const partly = store.orderByKey("partly-refunded");
    expect(partly.lines.map((l) => [l.title, l.refunded])).toEqual([
      ["Ceramic Mug", 1],
      ["Canvas Tote", 0],
    ]);
    const [call] = store.calls.filter((c) => c.op === "createRefund" && c.args[0].orderId === dan.id);
    expect(call!.args[0]).toMatchObject({ operation: "refundCreate", variables: { input: { orderId: dan.id, notify: false } } });
  });

  it("keys each refund by UUIDv5 of the seed key and the created order's id", async () => {
    const store = devStore();
    await seed(store.deps);
    const keyOf = (key: string) =>
      store.calls.find((c) => c.op === "createRefund" && c.args[0].orderId === store.orderByKey(key).id)!.args[0].variables.key;
    expect(store.orderByKey("dan-refunded").id).toBe("gid://shopify/Order/9008");
    expect(keyOf("dan-refunded")).toBe("3f8058f3-ad50-5956-8a17-d5ec1b323e69");
    expect(keyOf("partly-refunded")).toBe("373d227d-6961-5f47-86ce-3e516032eab4");
  });

  it("cancels an order by starting the cancel and looking at its job until done, refunded and with notifications off", async () => {
    const store = devStore();
    await seed(store.deps);
    const frank = store.orderByKey("frank-cancelled");
    expect(frank.cancelledAt).not.toBeNull();
    expect(frank.refunds.map((r) => r.amount)).toEqual(["24.0"]);
    const starts = store.calls.filter((c) => c.op === "startCancel");
    expect(starts).toHaveLength(1);
    expect(starts[0]!.args[0].variables).toMatchObject({
      orderId: frank.id,
      notifyCustomer: false,
      refundMethod: { originalPaymentMethodsRefund: true },
    });
    expect(store.calls.filter((c) => c.op === "pollJob").length).toBeGreaterThan(0);
    expect(store.orders.filter((o) => o.cancelledAt).map((o) => o.id)).toEqual([frank.id]);
  });

  it("starts a cancel again after an unclear start, when a re-read shows the order still not cancelled", async () => {
    const store = devStore({ writeFaults: { startCancel: { 1: "lost" } } });
    await seed(store.deps);
    const frank = store.orderByKey("frank-cancelled");
    const starts = store.calls.filter((c) => c.op === "startCancel").map((c) => store.calls.indexOf(c));
    expect(starts).toHaveLength(2);
    expect(store.calls.slice(starts[0]! + 1, starts[1])).toContainEqual({ op: "buildSnapshot", args: [frank.id] });
    expect(frank.cancelledAt).not.toBeNull();
    expect(frank.refunds).toHaveLength(1);
  });

  it("does not start a cancel again when the unclear start went through", async () => {
    const store = devStore({ writeFaults: { startCancel: { 1: "unclear" } } });
    await seed(store.deps);
    expect(store.calls.filter((c) => c.op === "startCancel")).toHaveLength(1);
    expect(store.orderByKey("frank-cancelled").cancelledAt).not.toBeNull();
  });

  it("makes no writes on a second seed days later, dating existing orders' events from their own seed day", async () => {
    const store = devStore();
    await seed(store.deps);
    await store.deps.sleep(3 * 24 * 60 * 60_000 + 7 * 60 * 60_000);
    const before = store.calls.length;
    await seed(store.deps);
    const writes = store.calls.slice(before).filter((c) => c.op === "orderCreate" || LATER_WRITES.includes(c.op));
    expect(writes).toEqual([]);
  });

  it("does not ship an order again when its unclear fulfillment went through, and re-reads it before going on", async () => {
    const store = devStore({ writeFaults: { fulfillmentCreate: { 1: "unclear" } } });
    await seed(store.deps);
    const alice = store.orderByKey("alice-in-transit");
    expect(alice.fulfillments).toHaveLength(1);
    expect(store.calls.filter((c) => c.op === "fulfillmentCreate" && c.args[0].trackingInfo.number === "PW500101")).toHaveLength(1);
    const failed = store.calls.findIndex((c) => c.op === "fulfillmentCreate");
    expect(store.calls[failed + 1]).toEqual({ op: "buildSnapshot", args: [alice.id] });
    expect(eventsOf(alice)).toEqual([["IN_TRANSIT 2026-12-17T23:00:00Z", "IN_TRANSIT 2026-12-19T11:45:00Z"]]);
  });

  it("ships an order again after an unclear fulfillment that did not go through", async () => {
    const store = devStore({ writeFaults: { fulfillmentCreate: { 1: "lost" } } });
    await seed(store.deps);
    expect(store.calls.filter((c) => c.op === "fulfillmentCreate" && c.args[0].trackingInfo.number === "PW500101")).toHaveLength(2);
    expect(store.orderByKey("alice-in-transit").fulfillments).toHaveLength(1);
  });

  it("never doubles a tracking event, whether an unclear event went through or a throttled one did not", async () => {
    const store = devStore({ writeFaults: { fulfillmentEventCreate: { 1: "unclear", 4: "throttled", 6: "lost" } } });
    await seed(store.deps);
    expect(store.calls.filter((c) => c.op === "fulfillmentEventCreate").length).toBeGreaterThan(6);
    for (const key of keys) {
      const events = eventsOf(store.orderByKey(key));
      expect(events.map((e) => e.length), key).toEqual(definedEventCounts(key));
      for (const e of events) expect(new Set(e).size, key).toBe(e.length);
    }
  });

  it("does not refund again when an unclear refund went through", async () => {
    const store = devStore({ writeFaults: { createRefund: { 1: "unclear" } } });
    await seed(store.deps);
    expect(store.orderByKey("dan-refunded").refunds).toHaveLength(1);
    expect(store.orderByKey("dan-refunded").lines.map((l) => l.refunded)).toEqual([1]);
  });

  it("sends the same refund under the same key again after an unclear refund that did not go through", async () => {
    const store = devStore({ writeFaults: { createRefund: { 1: "lost" } } });
    await seed(store.deps);
    const sent = store.calls.filter((c) => c.op === "createRefund" && c.args[0].orderId === store.orderByKey("dan-refunded").id);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.args[0]).toEqual(sent[0]!.args[0]);
    expect(store.orderByKey("dan-refunded").refunds).toHaveLength(1);
  });

  it("stops on an order whose shipping keeps failing, naming it", async () => {
    const store = devStore({ writeFaults: { fulfillmentCreate: { 1: "lost", 2: "lost", 3: "lost" } } });
    await expect(seed(store.deps)).rejects.toThrow(/alice-in-transit: ship PW500101/);
  });

  it("makes no writes on a second full seed", async () => {
    const store = devStore();
    await seed(store.deps);
    const before = store.calls.length;
    await seed(store.deps);
    const writes = store.calls.slice(before).filter((c) => c.op === "orderCreate" || LATER_WRITES.includes(c.op));
    expect(writes).toEqual([]);
  });
});

describe("seed:verify", () => {
  it("finds nothing to report on a freshly seeded store, and works out the day it was seeded on", async () => {
    const store = devStore();
    await seed(store.deps);
    expect(await verifySeed(store.deps)).toEqual({ seedDay: "2026-12-20", mismatches: [] });
  });
});

describe("seed:verify against a changed store", () => {
  it("lists every injected mismatch, still working out the seed day days later", async () => {
    const store = devStore();
    await seed(store.deps);
    await store.deps.sleep(3 * 24 * 60 * 60_000);

    // Shopify-assigned ids and the times Shopify will not backdate are not compared.
    const alice = store.orderByKey("alice-in-transit");
    alice.id = "gid://shopify/Order/1";
    alice.fulfillments[0]!.id = "gid://shopify/Fulfillment/1";
    alice.fulfillments[0]!.createdAt = "2026-12-22T00:00:00Z";
    store.orderByKey("dan-refunded").refunds[0]!.id = "gid://shopify/Refund/1";

    store.orderByKey("bob-two-mugs").fulfillments[0]!.events.pop();
    store.orderByKey("erin-stale").fulfillments[0]!.events[1]!.happenedAt = "2026-12-08T11:55:00Z";
    store.orderByKey("dan-refunded").refunds[0]!.note = "Changed";
    store.orderByKey("out-for-delivery").cancelledAt = "2026-12-22T09:00:00Z";
    store.orderByKey("frank-partly-fulfilled").lines[1]!.quantity = 2;
    store.orderByKey("carol-cancel").input.processedAt = "2026-12-17T15:30:00Z";
    store.orderByKey("carol-address-change").input.shippingAddress.zip = "60202";
    store.orderByKey("spare-unfulfilled").tags = [];

    const result = await verifySeed(store.deps);
    expect(result.seedDay).toBe("2026-12-20");
    expect(result.mismatches).toEqual([
      "orders disagree on the seed day: 13 on 2026-12-20, 1 on 2026-12-19",
      'bob-two-mugs: fulfillment events is ["IN_TRANSIT at 2026-12-13T00:00:00.000Z: \\"Picked up by Parcelway\\""], expected ["IN_TRANSIT at 2026-12-13T00:00:00.000Z: \\"Picked up by Parcelway\\"","DELIVERED at 2026-12-15T18:20:00.000Z: \\"Left at front door\\""]',
      'carol-cancel: processedAt is "2026-12-17T15:30:00Z", expected "2026-12-18T15:30:00Z"',
      'carol-address-change: shipping address differs in zip',
      'dan-refunded: refunds is ["18.00 USD \\"Changed\\""], expected ["18.00 USD \\"Mug arrived cracked\\""]',
      'out-for-delivery: cancelled is true, expected false',
      'out-for-delivery: cancel reason is "CUSTOMER", expected null',
      'erin-stale: fulfillment events is ["IN_TRANSIT at 2026-12-03T01:30:00.000Z: \\"Departed origin facility\\"","IN_TRANSIT at 2026-12-08T11:55:00.000Z: \\"Arrived at regional hub\\""], expected ["IN_TRANSIT at 2026-12-03T01:30:00.000Z: \\"Departed origin facility\\"","IN_TRANSIT at 2026-12-08T10:55:00.000Z: \\"Arrived at regional hub\\""]',
      'frank-partly-fulfilled: total is "56.0 USD", expected "44.0 USD"',
      'frank-partly-fulfilled: Enamel Pin Set quantity is 2, expected 1',
      'frank-partly-fulfilled: Enamel Pin Set unfulfilled quantity is 2, expected 1',
      'spare-unfulfilled: no order carries seed:spare-unfulfilled',
    ]);
  });

  it("says once that the orders disagree on the seed day, besides each order off it", async () => {
    const store = devStore();
    await seed(store.deps);
    store.orderByKey("carol-cancel").input.processedAt = "2026-12-17T15:30:00Z";
    const { seedDay, mismatches } = await verifySeed(store.deps);
    expect(seedDay).toBe("2026-12-20");
    expect(mismatches[0]).toBe("orders disagree on the seed day: 14 on 2026-12-20, 1 on 2026-12-19");
  });

  it("reports a missing order at once unless asked to wait for search, and finds a just-created one when it waits", async () => {
    const store = devStore();
    await seed(store.deps);
    const lagging = store.orderByKey("spare-unfulfilled");
    lagging.searchableAt = store.deps.clock() + 8_000;
    const before = store.deps.clock();
    expect((await verifySeed(store.deps)).mismatches).toEqual(["spare-unfulfilled: no order carries seed:spare-unfulfilled"]);
    expect(store.deps.clock()).toBe(before);
    expect((await verifySeed({ ...store.deps, patient: true })).mismatches).toEqual([]);
  });

  it("names no customer address when an email differs", async () => {
    const store = devStore();
    await seed(store.deps);
    store.orderByKey("alice-in-transit").input.email = "someone.else@gmail.com";
    const { mismatches } = await verifySeed(store.deps);
    expect(mismatches).toEqual(["alice-in-transit: email is not its customer's address"]);
  });
});

describe("seed:reset", () => {
  /** A seeded store plus two orders the seed did not make, and a second order under one seed tag. */
  async function seededWithOthers() {
    const store = devStore();
    await seed(store.deps);
    const line = { title: "Canvas Tote", quantity: 1, priceSet: { shopMoney: { amount: "24.0", currencyCode: "USD" } } };
    const shopper = await store.deps.client.orderCreate({ tags: [], lineItems: [line] });
    const wholesale = await store.deps.client.orderCreate({ tags: ["wholesale", "seeded-by-hand"], lineItems: [line] });
    const twin = await store.deps.client.orderCreate({ tags: ["seed:bob-two-mugs"], lineItems: [line] });
    return { store, others: [shopper.id, wholesale.id], twin: twin.id };
  }

  it("deletes every seed-tagged order and nothing else", async () => {
    const { store, others, twin } = await seededWithOthers();
    const seeded = store.orders.filter((o) => o.tags.some((t) => t.startsWith("seed:"))).map((o) => o.id);
    const before = store.calls.length;

    const result = await resetSeed(store.deps);

    const deleted = store.calls.slice(before).filter((c) => c.op === "orderDelete").map((c) => c.args[0]);
    expect(deleted.toSorted()).toEqual(seeded.toSorted());
    expect(deleted).toContain(twin);
    expect(store.orders.map((o) => o.id)).toEqual(others);
    expect(result.deleted).toHaveLength(keys.length + 1);
    const writes = store.calls.slice(before).filter((c) => c.op !== "orderDelete" && c.op !== "findBySeedTag");
    expect(writes).toEqual([]);
  });

  it("finds nothing to delete on a second reset", async () => {
    const { store } = await seededWithOthers();
    await resetSeed(store.deps);
    const before = store.calls.length;
    expect((await resetSeed(store.deps)).deleted).toEqual([]);
    expect(store.calls.slice(before).filter((c) => c.op === "orderDelete")).toEqual([]);
  });

  it("stops at a delete that returns a user error, logging the order's key and name", async () => {
    const store = devStore({ deleteRefused: ["dan-refunded"] });
    await seed(store.deps);
    const lines: string[] = [];
    await expect(resetSeed({ ...store.deps, log: (l) => lines.push(l) })).rejects.toThrow("dan-refunded #5008: delete failed (user error: Order cannot be deleted)");
    expect(lines.at(-1)).toMatch(/dan-refunded #5008/);
    // Orders before it are gone; it and the ones after it are untouched.
    const at = keys.indexOf("dan-refunded");
    expect(store.orders.map((o) => o.tags[0])).toEqual(keys.slice(at).map((k) => `seed:${k}`));
  });
});
