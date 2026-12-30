import { describe, expect, it } from "vitest";
import type { SharedOrder } from "../evals/orders";
import { buildUpdateShippingAddress } from "./actions";
import { StoreError } from "./errors";
import { createFakeStore } from "./fake";
import type { StoreWrites } from "./writes";
import { createShopifyClient } from "./shopify/client";
import { createShopifyWrites } from "./shopify/writes";
import orderUnfulfilled from "./shopify/fixtures/order-unfulfilled.json";
import orderUpdate from "./shopify/fixtures/order-update.json";
import unsupportedCountry from "./shopify/fixtures/order-update-unsupported-country.json";
import changeBefore from "./shopify/fixtures/address-change-before.json";
import changeUpdate from "./shopify/fixtures/address-change-update.json";
import changeAfter from "./shopify/fixtures/address-change-after.json";
import changeUsBefore from "./shopify/fixtures/address-change-us-before.json";
import changeUsUpdate from "./shopify/fixtures/address-change-us-update.json";
import changeUsAfter from "./shopify/fixtures/address-change-us-after.json";

const ORDER_ID = "gid://shopify/Order/19092573192379";
const ACTION_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const TICKET_ID = "0190a1b2-0000-7000-8000-000000000001";

// The address recorded in order-unfulfilled.json, written by hand for the fake.
const currentAddress = {
  firstName: "Ana",
  lastName: "Example",
  address1: "1 Example Street",
  address2: null,
  city: "Springfield",
  province: null,
  provinceCode: null,
  zip: "00000",
  country: "Exampleland",
  countryCode: "PK",
};

const order: SharedOrder = {
  id: ORDER_ID,
  name: "#5901",
  email: "ana.example@example.com",
  customerFirstName: "Ana",
  processedDaysAgo: 3,
  currency: "PKR",
  lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1 }],
  total: "61.0",
  totalRefunded: "0.0",
  shippingAddress: currentAddress,
};

// Matches the recorded orderUpdate response (22 New Road, PK).
const payload = buildUpdateShippingAddress({
  actionId: ACTION_ID,
  ticketId: TICKET_ID,
  orderId: ORDER_ID,
  address: {
    firstName: "Ana",
    lastName: "Example",
    address1: "22 New Road",
    city: "Springfield",
    zip: "00001",
    countryCode: "PK",
  },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Recorded {
  writes: StoreWrites;
  /** Variables of every mutation sent. */
  sent: unknown[];
  mutations: string[];
}

/** Serves the recorded orderUpdate and order reads through the injected transport. */
function recordedWrites(mutationResponse: () => Response = () => json(orderUpdate.body)): Recorded {
  const sent: unknown[] = [];
  const mutations: string[] = [];
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: { id?: string } };
    if (query.trimStart().startsWith("mutation")) {
      mutations.push(query);
      sent.push(variables);
      return mutationResponse();
    }
    if (variables.id === ORDER_ID) return json({ data: orderUnfulfilled.body.data });
    return json({ data: { order: null } });
  };
  const client = createShopifyClient(
    { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
    transport,
    undefined,
    { sleep: async () => {} },
  );
  return { writes: createShopifyWrites(client), sent, mutations };
}

function fakeWrites(): StoreWrites {
  return createFakeStore({ now: new Date("2026-12-17T00:03:44Z"), extraOrders: [order] });
}

describe.each<[string, () => StoreWrites]>([
  ["in-memory fake", fakeWrites],
  ["real Shopify (recorded responses)", () => recordedWrites().writes],
])("write contract: %s", (_label, make) => {
  it("reads the order's current shipping address", async () => {
    expect(await make().readShippingAddress(ORDER_ID)).toEqual(currentAddress);
  });

  it("reports not_found when reading an unknown order", async () => {
    await expect(make().readShippingAddress("gid://shopify/Order/1")).rejects.toMatchObject({
      detail: { kind: "not_found" },
    });
  });

  it("accepts the stored address-change payload", async () => {
    await expect(make().updateShippingAddress(payload)).resolves.toBeUndefined();
  });
});

// Recorded live: Shopify merges what is sent, so only an explicit null clears a field.
interface Recording {
  body: { data: { order?: { id: string; shippingAddress: Record<string, string | null> }; orderUpdate?: unknown } };
}
interface Move {
  label: string;
  before: Recording;
  update: { body: unknown };
  after: Recording;
  address: Record<string, string>;
  expectBefore: Record<string, string>;
  expectAfter: Record<string, string | null>;
}

const moves: Move[] = [
  {
    label: "removes line 2 and province",
    before: changeBefore,
    update: changeUpdate,
    after: changeAfter,
    address: { address1: "5 Garden Road", city: "Lahore", zip: "54001", countryCode: "PK" },
    expectBefore: { address2: "Apt 4", province: "PB" },
    expectAfter: {
      firstName: "Ana",
      lastName: "Example",
      address1: "5 Garden Road",
      address2: null,
      city: "Lahore",
      province: null,
      provinceCode: null,
      zip: "54001",
      country: "Pakistan",
      countryCode: "PK",
    },
  },
  {
    label: "changes a US state and keeps the recipient",
    before: changeUsBefore,
    update: changeUsUpdate,
    after: changeUsAfter,
    address: { address1: "742 Evergreen Terrace", city: "Los Angeles", zip: "90001", countryCode: "US", provinceCode: "CA" },
    expectBefore: { address2: "Suite 9", province: "New York", provinceCode: "NY" },
    expectAfter: {
      firstName: "Ana",
      lastName: "Example",
      address1: "742 Evergreen Terrace",
      address2: null,
      city: "Los Angeles",
      province: "California",
      provinceCode: "CA",
      zip: "90001",
      country: "United States",
      countryCode: "US",
    },
  },
];

function fakeMove(m: Move): StoreWrites {
  const a = m.before.body.data.order!.shippingAddress;
  return createFakeStore({
    now: new Date("2026-12-17T00:03:44Z"),
    extraOrders: [
      {
        ...order,
        id: m.before.body.data.order!.id,
        name: "#5990",
        shippingAddress: {
          firstName: a.firstName!,
          lastName: a.lastName!,
          address1: a.address1!,
          address2: a.address2!,
          city: a.city!,
          province: a.province!,
          provinceCode: a.provinceCode!,
          zip: a.zip!,
          country: a.country!,
          countryCode: a.countryCodeV2!,
        },
      },
    ],
  });
}

/** Serves the recorded reads before the update, then the recorded reads after it. */
function recordedMove(m: Move): StoreWrites {
  let updated = false;
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { query } = JSON.parse(String(init?.body)) as { query: string };
    if (query.trimStart().startsWith("mutation")) {
      updated = true;
      return json(m.update.body);
    }
    return json((updated ? m.after : m.before).body);
  };
  const client = createShopifyClient(
    { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
    transport,
    undefined,
    { sleep: async () => {} },
  );
  return createShopifyWrites(client);
}

describe.each<[string, (m: Move) => StoreWrites]>([
  ["in-memory fake", fakeMove],
  ["real Shopify (recorded responses)", recordedMove],
])("address change contract: %s", (_label, make) => {
  describe.each(moves)("update $label", (m) => {
    const orderId = m.before.body.data.order!.id;
    const movePayload = buildUpdateShippingAddress({ actionId: ACTION_ID, ticketId: TICKET_ID, orderId, address: m.address });

    it("sends the location as given, nulls for what is missing, and no recipient", () => {
      const sent = movePayload.variables.input.shippingAddress;
      expect(sent).toHaveProperty("address2", null);
      if (!m.address.provinceCode) expect(sent).toHaveProperty("provinceCode", null);
      for (const key of ["firstName", "lastName", "company", "phone"]) expect(sent).not.toHaveProperty(key);
    });

    it("leaves the order with the new address", async () => {
      const writes = make(m);
      expect(await writes.readShippingAddress(orderId)).toMatchObject(m.expectBefore);
      await writes.updateShippingAddress(movePayload);
      expect(await writes.readShippingAddress(orderId)).toEqual(m.expectAfter);
    });
  });
});

describe("real write implementation", () => {
  it("sends the stored variables unchanged, in one orderUpdate that touches only shippingAddress", async () => {
    const r = recordedWrites();
    await r.writes.updateShippingAddress(payload);
    expect(r.sent).toEqual([payload.variables]);
    expect(r.mutations).toHaveLength(1);
    expect(r.mutations[0]).toContain("orderUpdate(input: $input)");
  });

  it("raises user_error when Shopify returns userErrors", async () => {
    const r = recordedWrites(() =>
      json({
        data: {
          orderUpdate: { order: null, userErrors: [{ field: ["input", "shippingAddress"], message: "Invalid" }] },
        },
      }),
    );
    await expect(r.writes.updateShippingAddress(payload)).rejects.toMatchObject({
      detail: { kind: "user_error", errors: [{ message: "Invalid", field: ["input", "shippingAddress"] }] },
    });
  });

  it("raises user_error for a country the store does not ship to, as Shopify recorded it", async () => {
    const r = recordedWrites(() => json(unsupportedCountry.body));
    await expect(r.writes.updateShippingAddress(payload)).rejects.toMatchObject({
      detail: {
        kind: "user_error",
        errors: [{ message: "Country/region not supported", field: ["shippingAddress", "country"] }],
      },
    });
  });

  it("returns unreachable when the request never left", async () => {
    const r = recordedWrites(() => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    });
    await expect(r.writes.updateShippingAddress(payload)).rejects.toMatchObject({ detail: { kind: "unreachable" } });
    expect(r.sent).toHaveLength(1);
  });

  it("returns throttled without retrying", async () => {
    const r = recordedWrites(() =>
      json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }),
    );
    await expect(r.writes.updateShippingAddress(payload)).rejects.toMatchObject({ detail: { kind: "throttled" } });
    expect(r.sent).toHaveLength(1);
  });

  it("returns unclear on a 5xx without retrying", async () => {
    const r = recordedWrites(() => new Response("boom", { status: 502 }));
    await expect(r.writes.updateShippingAddress(payload)).rejects.toMatchObject({ detail: { kind: "unclear" } });
    expect(r.sent).toHaveLength(1);
  });
});

describe("fake write behaviour", () => {
  const fake = () => createFakeStore({ now: new Date("2026-12-17T00:03:44Z"), extraOrders: [order] });

  it("changes the address that is read back and the one in the snapshot", async () => {
    const store = fake();
    await store.updateShippingAddress(payload);
    const expected = { ...currentAddress, address1: "22 New Road", zip: "00001" };
    expect(await store.readShippingAddress(ORDER_ID)).toEqual(expected);
    expect((await store.buildSnapshot(ORDER_ID)).shippingAddress).toEqual(expected);
  });

  it("forgets the old country name when the country changes", async () => {
    const store = fake();
    await store.updateShippingAddress(buildUpdateShippingAddress({
      actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID,
      address: { firstName: "Ana", lastName: "Example", address1: "1 Rue", city: "Lyon", zip: "69001", countryCode: "FR" },
    }));
    expect(await store.readShippingAddress(ORDER_ID)).toMatchObject({ countryCode: "FR", country: null });
  });

  it("reports a user error for an unknown order", async () => {
    const bad = { ...payload, orderId: "gid://shopify/Order/1", variables: { input: { ...payload.variables.input, id: "gid://shopify/Order/1" } } };
    await expect(fake().updateShippingAddress(bad)).rejects.toMatchObject({ detail: { kind: "user_error" } });
  });

  it("fails as unreachable on request, leaving the address alone", async () => {
    const store = createFakeStore({
      now: new Date(),
      extraOrders: [order],
      unreachable: { updateShippingAddress: true },
    });
    const err = await store.updateShippingAddress(payload).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoreError);
    expect(err).toMatchObject({ detail: { kind: "unreachable" } });
    expect(await store.readShippingAddress(ORDER_ID)).toEqual(currentAddress);
  });

  it("makes a write unclear on request, with or without the change applied", async () => {
    const unclear = (applied: boolean) =>
      createFakeStore({ now: new Date(), extraOrders: [order], unclear: { updateShippingAddress: { applied } } });

    const applied = unclear(true);
    await expect(applied.updateShippingAddress(payload)).rejects.toMatchObject({ detail: { kind: "unclear" } });
    expect(await applied.readShippingAddress(ORDER_ID)).toMatchObject({ address1: "22 New Road", zip: "00001" });

    const notApplied = unclear(false);
    await expect(notApplied.updateShippingAddress(payload)).rejects.toBeInstanceOf(StoreError);
    expect(await notApplied.readShippingAddress(ORDER_ID)).toEqual(currentAddress);
  });
});
