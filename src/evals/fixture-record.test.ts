import { describe, expect, it } from "vitest";
import type { SeedOrderRef } from "../store/shopify/seed";
import { recordFixtures, type RecordDeps } from "./fixture-record";
import { demoStore } from "./orders";

const REAL = { base: "realperson", domain: "real-shop.myshopify.com", secret: "shpss_0123456789abcdef" };

/** A live snapshot response for a seeded order, as Shopify returns it. */
function response(id: string, name: string, email: string, extra: Record<string, unknown> = {}) {
  return {
    status: 200,
    body: {
      data: {
        order: {
          id,
          name,
          email,
          processedAt: "2026-12-22T13:50:00Z",
          customer: { firstName: "Dan" },
          tags: [],
          fulfillments: [{ id: "gid://shopify/Fulfillment/9001", createdAt: "2026-12-25T10:04:11Z" }],
          ...extra,
        },
      },
      extensions: { cost: { requestedQueryCost: 20, actualQueryCost: 12 } },
    },
  };
}

interface Store {
  /** Orders by seed tag. */
  tagged: Record<string, SeedOrderRef[]>;
  /** Raw snapshot responses by order id. */
  responses: Record<string, ReturnType<typeof response>>;
}

function deps(store: Store): RecordDeps & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    client: { findBySeedTag: async (tag) => store.tagged[tag] ?? [] },
    readSnapshot: async (orderId) => {
      reads.push(orderId);
      const r = store.responses[orderId];
      if (!r) throw new Error(`no response for ${orderId}`);
      return r;
    },
    definition: demoStore,
    secrets: [REAL.domain, REAL.secret, REAL.base],
  };
}

const gmail = (tag: string) => `${REAL.base}+${tag}@gmail.com`;

/** Every recorded order present once, each holding its customer's real address. */
function seeded(): Store {
  return {
    tagged: {
      "seed:out-for-delivery": [{ id: "gid://shopify/Order/71", name: "#5009", tags: [] }],
      "seed:frank-partly-fulfilled": [{ id: "gid://shopify/Order/72", name: "#5013", tags: [] }],
      "seed:partly-refunded": [{ id: "gid://shopify/Order/73", name: "#5012", tags: [] }],
    },
    responses: {
      "gid://shopify/Order/71": response("gid://shopify/Order/71", "#5009", gmail("dan")),
      "gid://shopify/Order/72": response("gid://shopify/Order/72", "#5013", gmail("frank")),
      "gid://shopify/Order/73": response("gid://shopify/Order/73", "#5012", gmail("erin")),
    },
  };
}

describe("recordFixtures", () => {
  it("records each fulfillment fixture from its seeded order, with the customer's stand-in address", async () => {
    const d = deps(seeded());
    const files = await recordFixtures(d);

    expect(files.map((f) => f.file)).toEqual(["order-fulfilled.json", "order-partly-fulfilled.json", "order-partly-refunded.json"]);
    const fulfilled = JSON.parse(files[0]!.text);
    expect(fulfilled.status).toBe(200);
    expect(fulfilled.body.data.order.name).toBe("#5009");
    expect(fulfilled.body.data.order.email).toBe("shopper+dan@example.test");
    expect(fulfilled.body.data.order.fulfillments[0].createdAt).toBe("2026-12-25T10:04:11Z");
    expect(JSON.parse(files[1]!.text).body.data.order.email).toBe("shopper+frank@example.test");
    expect(JSON.parse(files[2]!.text).body.data.order.email).toBe("shopper+erin@example.test");
    expect(d.reads).toEqual(["gid://shopify/Order/71", "gid://shopify/Order/72", "gid://shopify/Order/73"]);
  });

  it.each([
    ["the shop domain", { note: `see https://${REAL.domain}/admin` }],
    ["the shop domain in other case", { note: `see https://${REAL.domain.toUpperCase()}/admin` }],
    ["the app secret", { note: REAL.secret }],
    ["the real email base", { customer: { firstName: REAL.base } }],
    ["a real address elsewhere in the order", { note: "contact someone@gmail.com" }],
  ])("records nothing when a response holds %s, naming the fixture but not the value", async (_, extra) => {
    const store = seeded();
    store.responses["gid://shopify/Order/72"] = response("gid://shopify/Order/72", "#5013", gmail("frank"), extra);

    const error = (await recordFixtures(deps(store)).catch((e: unknown) => e)) as Error;

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("order-partly-fulfilled.json");
    for (const value of [REAL.domain, REAL.secret, REAL.base, "someone@gmail.com"]) expect(error.message.toLowerCase()).not.toContain(value);
  });

  it.each([
    ["no order carries", []],
    [
      "2 orders carry",
      [
        { id: "gid://shopify/Order/72", name: "#5013", tags: [] },
        { id: "gid://shopify/Order/79", name: "#5099", tags: [] },
      ],
    ],
  ])("stops before reading when %s the seed tag, naming the key", async (words, refs) => {
    const store = seeded();
    store.tagged["seed:frank-partly-fulfilled"] = refs;
    const d = deps(store);

    await expect(recordFixtures(d)).rejects.toThrow(`frank-partly-fulfilled: ${words} seed:frank-partly-fulfilled; run npm run seed first`);
    expect(d.reads).toEqual(["gid://shopify/Order/71"]);
  });

  it("stops naming the key when the order reads back as not found", async () => {
    const store = seeded();
    store.responses["gid://shopify/Order/72"] = { status: 200, body: { data: { order: null } } } as never;

    await expect(recordFixtures(deps(store))).rejects.toThrow("frank-partly-fulfilled: gid://shopify/Order/72 read back as no order");
  });
});
