import { describe, expect, it } from "vitest";
import type { SharedOrder } from "../evals/orders";
import { buildRefundOrder, serialisePayload } from "./actions";
import { createFakeStore } from "./fake";
import type { Store } from "./snapshot";
import type { StoreWrites } from "./writes";
import { createShopifyClient } from "./shopify/client";
import { createShopifyStore } from "./shopify/store";
import { createShopifyWrites } from "./shopify/writes";
import refundOrder from "./shopify/fixtures/refund-order.json";
import suggestedRefund from "./shopify/fixtures/suggested-refund.json";
import refundCreate from "./shopify/fixtures/refund-create.json";

const ORDER_ID = "gid://shopify/Order/19092573192379";
const TOTE = "gid://shopify/LineItem/51134660870331";
const MUG = "gid://shopify/LineItem/51134660903099";
const ACTION_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const TICKET_ID = "0190a1b2-0000-7000-8000-000000000001";
// The Action id in the note of the refund recorded on the order.
const RECORDED_ACTION_ID = "0f324fc0-31c4-46b9-a945-30e56da2b602";

// The order as recorded in refund-order.json, written by hand for the fake. The suggested refund
// and refundCreate responses were recorded against this order, so the three are kept together.
const order: SharedOrder = {
  id: ORDER_ID,
  name: "#5901",
  email: "ana.example@example.com",
  customerFirstName: "Ana",
  processedDaysAgo: 3,
  currency: "PKR",
  lineItems: [
    { id: TOTE, title: "Canvas Tote", quantity: 1, unitPrice: "25.0", fulfilledQuantity: 1 },
    { id: MUG, title: "Ceramic Mug", quantity: 2, unitPrice: "18.0", fulfilledQuantity: 2, refundedQuantity: 1 },
  ],
  total: "61.0",
  totalRefunded: "18.0",
  fulfillmentStatus: "FULFILLED",
  financialStatus: "PARTIALLY_REFUNDED",
  refunds: [
    {
      id: "gid://shopify/Refund/1121274167483",
      at: { daysAgo: 3, time: "00:04:04" },
      amount: { amount: "18.0", currencyCode: "PKR" },
      note: `spike: ticket T-001 action ${RECORDED_ACTION_ID}`,
    },
  ],
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

interface Recorded {
  store: Store;
  writes: StoreWrites;
  /** Variables of every request that reached Shopify, with its query. */
  requests: { query: string; variables: Record<string, unknown> }[];
}

/** Serves the recorded suggested refund, refundCreate response and order through the injected transport. */
function recorded(): Recorded {
  const requests: Recorded["requests"] = [];
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    requests.push({ query, variables });
    if (query.trimStart().startsWith("mutation")) return json(refundCreate.body);
    if (variables.id !== ORDER_ID) return json({ data: { order: null } });
    if (query.includes("suggestedRefund")) return json(suggestedRefund.body);
    return json(refundOrder.body);
  };
  const client = createShopifyClient(
    { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
    transport,
    undefined,
    { sleep: async () => {} },
  );
  return { store: createShopifyStore(client), writes: createShopifyWrites(client), requests };
}

const fake = (): Store & StoreWrites => createFakeStore({ now: new Date("2026-12-17T00:03:44Z"), timeZone: "UTC", extraOrders: [order] });

describe.each<[string, () => { store: Store; writes: StoreWrites }]>([
  ["in-memory fake", () => { const f = fake(); return { store: f, writes: f }; }],
  ["real Shopify (recorded responses)", recorded],
])("refund contract: %s", (_label, make) => {
  const oneMug = [{ lineItemId: MUG, quantity: 1 }];

  it("previews one mug as Shopify suggests it", async () => {
    const p = await make().store.previewRefund(ORDER_ID, oneMug);
    expect(p.amount).toEqual({ amount: "18.0", currencyCode: "PKR" });
    expect(p.refundLineItems).toEqual([{ lineItemId: MUG, title: "Ceramic Mug", quantity: 1 }]);
    expect(p.transactions).toHaveLength(1);
    expect(p.transactions[0]).toMatchObject({
      kind: "SUGGESTED_REFUND",
      gateway: "manual",
      amount: { amount: "18.0", currencyCode: "PKR" },
    });
    expect(p.transactions[0]!.parentId).toMatch(/^gid:\/\/shopify\/OrderTransaction\//);
  });

  it("creates nothing when previewing", async () => {
    const { store } = make();
    await store.previewRefund(ORDER_ID, oneMug);
    expect((await store.buildSnapshot(ORDER_ID)).refunds).toHaveLength(1);
  });

  it("reports not_found when previewing an unknown order", async () => {
    await expect(make().store.previewRefund("gid://shopify/Order/1", oneMug)).rejects.toMatchObject({
      detail: { kind: "not_found" },
    });
  });

  it("accepts the stored refund payload", async () => {
    const { store, writes } = make();
    const payload = buildRefundOrder({
      actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID,
      preview: await store.previewRefund(ORDER_ID, oneMug),
    });
    await expect(writes.createRefund(payload)).resolves.toMatchObject({ refundId: expect.stringMatching(/^gid:\/\/shopify\/Refund\//) });
  });

  it("finds the refund carrying an Action id in its note", async () => {
    const found = await make().writes.findRefundsByNote(ORDER_ID, RECORDED_ACTION_ID);
    expect(found).toEqual([
      {
        id: "gid://shopify/Refund/1121274167483",
        createdAt: "2026-12-14T00:04:04Z",
        amount: { amount: "18.0", currencyCode: "PKR" },
        note: `spike: ticket T-001 action ${RECORDED_ACTION_ID}`,
      },
    ]);
  });

  it("finds nothing for another Action id", async () => {
    expect(await make().writes.findRefundsByNote(ORDER_ID, ACTION_ID)).toEqual([]);
  });

  it("reports not_found when reconciling an unknown order", async () => {
    await expect(make().writes.findRefundsByNote("gid://shopify/Order/1", ACTION_ID)).rejects.toMatchObject({
      detail: { kind: "not_found" },
    });
  });
});

describe("real refund implementation", () => {
  it("previews the whole order from the lines still refundable", async () => {
    const r = recorded();
    await r.store.previewRefund(ORDER_ID, "whole_order");
    const preview = r.requests.find((q) => q.query.includes("suggestedRefund"))!;
    // The recorded order has one tote and one mug (of two) left to refund.
    expect(preview.variables.lines).toEqual([
      { lineItemId: TOTE, quantity: 1 },
      { lineItemId: MUG, quantity: 1 },
    ]);
  });

  it("previews given lines without a lookup of the order's lines", async () => {
    const r = recorded();
    await r.store.previewRefund(ORDER_ID, [{ lineItemId: MUG, quantity: 1 }]);
    expect(r.requests).toHaveLength(1);
    expect(r.requests[0]!.variables.lines).toEqual([{ lineItemId: MUG, quantity: 1 }]);
  });

  it("sends the stored variables unchanged, in one refundCreate with the idempotency key", async () => {
    const r = recorded();
    const payload = buildRefundOrder({
      actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID,
      preview: await r.store.previewRefund(ORDER_ID, [{ lineItemId: MUG, quantity: 1 }]),
    });
    r.requests.length = 0;
    await r.writes.createRefund(payload);
    expect(r.requests).toHaveLength(1);
    expect(r.requests[0]!.variables).toEqual(payload.variables);
    expect(r.requests[0]!.query).toContain("@idempotent(key: $key)");
  });

  it("raises user_error for Shopify's idempotency clash, which carries no field", async () => {
    const transport: typeof fetch = async (url) =>
      String(url).endsWith("/access_token")
        ? json({ access_token: "t", expires_in: 86400 })
        : json({
            data: {
              refundCreate: {
                refund: null,
                userErrors: [{ field: null, message: "Idempotency key has been used with a different request payload" }],
              },
            },
          });
    const client = createShopifyClient(
      { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
      transport, undefined, { sleep: async () => {} },
    );
    const payload = buildRefundOrder({
      actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID,
      preview: { amount: { amount: "18.0", currencyCode: "PKR" }, refundLineItems: [{ lineItemId: MUG, title: "Ceramic Mug", quantity: 1 }],
        transactions: [{ kind: "SUGGESTED_REFUND", gateway: "manual", amount: { amount: "18.0", currencyCode: "PKR" }, parentId: "gid://shopify/OrderTransaction/1" }] },
    });
    await expect(createShopifyWrites(client).createRefund(payload)).rejects.toMatchObject({
      detail: { kind: "user_error", errors: [{ field: null }] },
    });
  });
});

describe("fake refund behaviour", () => {
  const oneMug = [{ lineItemId: MUG, quantity: 1 }];
  const pay = async (store: Store, id = ACTION_ID, lines: Parameters<Store["previewRefund"]>[1] = oneMug) =>
    buildRefundOrder({ actionId: id, ticketId: TICKET_ID, orderId: ORDER_ID, preview: await store.previewRefund(ORDER_ID, lines) });

  it("previews the whole order as every refundable line", async () => {
    const p = await fake().previewRefund(ORDER_ID, "whole_order");
    expect(p.refundLineItems).toEqual([
      { lineItemId: TOTE, title: "Canvas Tote", quantity: 1 },
      { lineItemId: MUG, title: "Ceramic Mug", quantity: 1 },
    ]);
    expect(p.amount).toEqual({ amount: "43.0", currencyCode: "PKR" });
  });

  it("returns the same refund for a repeated key, and refunds once", async () => {
    const f = fake();
    const payload = await pay(f);
    const first = await f.createRefund(payload);
    const second = await f.createRefund(structuredClone(payload));
    expect(second).toEqual(first);
    const snap = await f.buildSnapshot(ORDER_ID);
    expect(snap.refunds).toHaveLength(2);
    expect(snap.totals.totalRefunded.amount).toBe("36.0");
  });

  it("rejects a repeated key with a different payload, as Shopify does", async () => {
    const f = fake();
    await f.createRefund(await pay(f));
    const other = await pay(f, ACTION_ID, [{ lineItemId: TOTE, quantity: 1 }]);
    await expect(f.createRefund(other)).rejects.toMatchObject({
      detail: { kind: "user_error", errors: [{ message: expect.stringContaining("different request payload"), field: null }] },
    });
  });

  it("records the refund with its note, the refunded quantity and the financial status", async () => {
    const f = fake();
    await f.createRefund(await pay(f, ACTION_ID, "whole_order"));
    const snap = await f.buildSnapshot(ORDER_ID);
    expect(snap.financialStatus).toBe("REFUNDED");
    expect(snap.lineItems.map((l) => l.refundedQuantity)).toEqual([1, 2]);
    expect(await f.findRefundsByNote(ORDER_ID, ACTION_ID)).toMatchObject([
      { amount: { amount: "43.0", currencyCode: "PKR" }, note: `ticket ${TICKET_ID} action ${ACTION_ID}` },
    ]);
  });

  it("serialises the same payload to the same bytes", async () => {
    expect(serialisePayload(await pay(fake()))).toBe(serialisePayload(await pay(fake())));
  });

  it("fails as unreachable on request, refunding nothing", async () => {
    const f = createFakeStore({ now: new Date(), extraOrders: [order], unreachable: { createRefund: true } });
    await expect(f.createRefund(await pay(f))).rejects.toMatchObject({ detail: { kind: "unreachable" } });
    expect((await f.buildSnapshot(ORDER_ID)).refunds).toHaveLength(1);
  });
});
