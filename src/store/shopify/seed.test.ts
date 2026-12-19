import { describe, expect, it } from "vitest";
import { StoreError } from "../errors";
import { createSeedClient, SeedGuardError } from "./seed";

const config = { storeDomain: "seed-store.myshopify.com", clientId: "id", clientSecret: "s", apiVersion: "2026-10" };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Sent {
  query: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  variables: Record<string, any>;
}

/** Scripted transport: answers the token call, then each graphql call from the queue. */
function harness(responses: Response[]) {
  const sent: Sent[] = [];
  const queue = [...responses];
  const transport = (async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "tok", expires_in: 86_400 });
    sent.push(JSON.parse(String(init?.body)));
    return queue.shift()!;
  }) as typeof fetch;
  return { sent, transport };
}

describe("store-domain guard", () => {
  const { transport } = harness([]);
  it("builds when the domain equals SEED_ALLOWED_STORE", () => {
    expect(() => createSeedClient(config, "seed-store.myshopify.com", transport)).not.toThrow();
  });
  it("refuses a different store", () => {
    expect(() => createSeedClient(config, "other.myshopify.com", transport)).toThrow(SeedGuardError);
  });
  it("refuses when SEED_ALLOWED_STORE is unset", () => {
    expect(() => createSeedClient(config, undefined, transport)).toThrow(SeedGuardError);
  });
});

describe("notifications", () => {
  it("orderCreate sends receipts off whatever the caller asks", async () => {
    const { sent, transport } = harness([
      json({ data: { orderCreate: { order: { id: "gid://shopify/Order/1", name: "#5001" }, userErrors: [] } } }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    const out = await seed.orderCreate({ email: "a@example.com", tags: ["seed:one"] } as never, {
      sendReceipt: true,
      sendFulfillmentReceipt: true,
    } as never);
    expect(out).toEqual({ id: "gid://shopify/Order/1", name: "#5001" });
    expect(sent[0]!.variables.options).toEqual({ sendReceipt: false, sendFulfillmentReceipt: false });
    expect(sent[0]!.variables.order.email).toBe("a@example.com");
  });

  it("fulfillmentCreate sends notifyCustomer false", async () => {
    const { sent, transport } = harness([
      json({ data: { fulfillmentCreate: { fulfillment: { id: "gid://shopify/Fulfillment/1" }, userErrors: [] } } }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    await seed.fulfillmentCreate({
      notifyCustomer: true,
      lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: "gid://shopify/FulfillmentOrder/1" }],
    } as never);
    expect(sent[0]!.variables.fulfillment.notifyCustomer).toBe(false);
    expect(sent[0]!.variables.fulfillment.lineItemsByFulfillmentOrder).toHaveLength(1);
  });
});

describe("fulfillmentEventCreate", () => {
  it("passes the event through and returns its id", async () => {
    const { sent, transport } = harness([
      json({ data: { fulfillmentEventCreate: { fulfillmentEvent: { id: "gid://shopify/FulfillmentEvent/1" }, userErrors: [] } } }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    const out = await seed.fulfillmentEventCreate({
      fulfillmentId: "gid://shopify/Fulfillment/1",
      status: "IN_TRANSIT",
      happenedAt: "2026-12-10T09:00:00Z",
    });
    expect(out.id).toBe("gid://shopify/FulfillmentEvent/1");
    expect(sent[0]!.variables.fulfillmentEvent.status).toBe("IN_TRANSIT");
  });
});

describe("findBySeedTag", () => {
  it("searches by tag and returns ids, names and tags", async () => {
    const { sent, transport } = harness([
      json({ data: { orders: { nodes: [{ id: "gid://shopify/Order/1", name: "#5001", tags: ["seed:one"] }] } } }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    const out = await seed.findBySeedTag("seed:one");
    expect(out).toEqual([{ id: "gid://shopify/Order/1", name: "#5001", tags: ["seed:one"] }]);
    expect(sent[0]!.variables.query).toBe('tag:"seed:one"');
  });

  it("refuses a tag outside the seed: namespace", async () => {
    const { sent, transport } = harness([]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    await expect(seed.findBySeedTag("vip")).rejects.toThrow(SeedGuardError);
    expect(sent).toHaveLength(0);
  });
});

describe("fulfillmentOrders", () => {
  it("returns each fulfillment order with its status and line item quantities", async () => {
    const { sent, transport } = harness([
      json({
        data: {
          order: {
            id: "gid://shopify/Order/1",
            fulfillmentOrders: {
              pageInfo: { hasNextPage: false },
              nodes: [
                {
                  id: "gid://shopify/FulfillmentOrder/11",
                  status: "IN_PROGRESS",
                  lineItems: {
                    pageInfo: { hasNextPage: false },
                    nodes: [
                      {
                        id: "gid://shopify/FulfillmentOrderLineItem/21",
                        totalQuantity: 2,
                        remainingQuantity: 1,
                        lineItem: { id: "gid://shopify/LineItem/31", title: "Ceramic Mug" },
                      },
                      {
                        id: "gid://shopify/FulfillmentOrderLineItem/22",
                        totalQuantity: 1,
                        remainingQuantity: 1,
                        lineItem: { id: "gid://shopify/LineItem/32", title: "Linen Apron" },
                      },
                    ],
                  },
                },
                { id: "gid://shopify/FulfillmentOrder/12", status: "CLOSED", lineItems: { pageInfo: { hasNextPage: false }, nodes: [] } },
              ],
            },
          },
        },
      }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    const out = await seed.fulfillmentOrders("gid://shopify/Order/1");
    expect(sent[0]!.variables).toEqual({ id: "gid://shopify/Order/1" });
    expect(out).toEqual([
      {
        id: "gid://shopify/FulfillmentOrder/11",
        status: "IN_PROGRESS",
        lineItems: [
          {
            id: "gid://shopify/FulfillmentOrderLineItem/21",
            lineItemId: "gid://shopify/LineItem/31",
            title: "Ceramic Mug",
            totalQuantity: 2,
            remainingQuantity: 1,
          },
          {
            id: "gid://shopify/FulfillmentOrderLineItem/22",
            lineItemId: "gid://shopify/LineItem/32",
            title: "Linen Apron",
            totalQuantity: 1,
            remainingQuantity: 1,
          },
        ],
      },
      { id: "gid://shopify/FulfillmentOrder/12", status: "CLOSED", lineItems: [] },
    ]);
  });

  it("returns an empty list for an order with no fulfillment orders", async () => {
    const { transport } = harness([
      json({ data: { order: { id: "gid://shopify/Order/2", fulfillmentOrders: { pageInfo: { hasNextPage: false }, nodes: [] } } } }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    expect(await seed.fulfillmentOrders("gid://shopify/Order/2")).toEqual([]);
  });

  it("refuses to return a partial list when there are more fulfillment orders than one page", async () => {
    const { transport } = harness([
      json({
        data: {
          order: {
            id: "gid://shopify/Order/4",
            fulfillmentOrders: {
              pageInfo: { hasNextPage: true },
              nodes: [{ id: "gid://shopify/FulfillmentOrder/41", status: "OPEN", lineItems: { pageInfo: { hasNextPage: false }, nodes: [] } }],
            },
          },
        },
      }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    await expect(seed.fulfillmentOrders("gid://shopify/Order/4")).rejects.toThrow(/more fulfillment orders/);
  });

  it("refuses to return a partial list when a fulfillment order has more line items than one page", async () => {
    const { transport } = harness([
      json({
        data: {
          order: {
            id: "gid://shopify/Order/5",
            fulfillmentOrders: {
              pageInfo: { hasNextPage: false },
              nodes: [{ id: "gid://shopify/FulfillmentOrder/51", status: "OPEN", lineItems: { pageInfo: { hasNextPage: true }, nodes: [] } }],
            },
          },
        },
      }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    await expect(seed.fulfillmentOrders("gid://shopify/Order/5")).rejects.toThrow(/more line items/);
  });

  it("reports an order that does not exist as not_found", async () => {
    const { transport } = harness([json({ data: { order: null } })]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    const err = await seed.fulfillmentOrders("gid://shopify/Order/3").catch((e) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(err.detail).toEqual({ kind: "not_found", what: "order" });
  });
});

describe("orderDelete tag guard", () => {
  it("deletes an order carrying a seed: tag", async () => {
    const { sent, transport } = harness([
      json({ data: { order: { id: "gid://shopify/Order/1", tags: ["vip", "seed:one"] } } }),
      json({ data: { orderDelete: { deletedId: "gid://shopify/Order/1", userErrors: [] } } }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    await seed.orderDelete("gid://shopify/Order/1");
    expect(sent[1]!.variables).toEqual({ orderId: "gid://shopify/Order/1" });
  });

  it("refuses an order without a seed: tag and sends no delete", async () => {
    const { sent, transport } = harness([json({ data: { order: { id: "gid://shopify/Order/2", tags: ["vip"] } } })]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    await expect(seed.orderDelete("gid://shopify/Order/2")).rejects.toThrow(SeedGuardError);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.query).not.toContain("orderDelete");
  });

  it("refuses an order that does not exist", async () => {
    const { sent, transport } = harness([json({ data: { order: null } })]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    await expect(seed.orderDelete("gid://shopify/Order/3")).rejects.toThrow(SeedGuardError);
    expect(sent).toHaveLength(1);
  });
});

describe("write errors", () => {
  it("returns throttled without retrying", async () => {
    const throttled = () =>
      json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], extensions: { cost: { requestedQueryCost: 10 } } });
    const { sent, transport } = harness([throttled(), throttled()]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    const err = await seed.fulfillmentEventCreate({ fulfillmentId: "f", status: "DELIVERED" }).catch((e) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(err.detail.kind).toBe("throttled");
    expect(sent).toHaveLength(1);
  });

  it("surfaces userErrors as user_error", async () => {
    const { transport } = harness([
      json({ data: { orderCreate: { order: null, userErrors: [{ field: ["order"], message: "bad" }] } } }),
    ]);
    const seed = createSeedClient(config, config.storeDomain, transport);
    const err = await seed.orderCreate({} as never).catch((e) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(err.detail.kind).toBe("user_error");
  });
});
