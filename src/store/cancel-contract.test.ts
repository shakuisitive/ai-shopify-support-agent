import { describe, expect, it } from "vitest";
import type { SharedOrder } from "../evals/orders";
import { buildCancelOrder } from "./actions";
import { createFakeStore } from "./fake";
import type { StoreWrites } from "./writes";
import { createShopifyClient } from "./shopify/client";
import { createShopifyWrites } from "./shopify/writes";
import cancelJob from "./shopify/fixtures/order-cancel-job.json";
import cancelNoRefundJob from "./shopify/fixtures/order-cancel-no-refund-job.json";
import pollDone from "./shopify/fixtures/order-cancel-poll-1.json";
import cancelFulfilledAttempt from "./shopify/fixtures/order-cancel-fulfilled-attempt.json";

const ORDER_ID = "gid://shopify/Order/19092574994619";
const FULFILLED_ID = "gid://shopify/Order/19092573192379";
const UNKNOWN_ID = "gid://shopify/Order/1";
const ACTION_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const TICKET_ID = "0190a1b2-0000-7000-8000-000000000001";
const JOB_ID = "gid://shopify/Job/e5b71f8b-87ab-4a2f-8aff-425b4378b80b";

// The orders as recorded, written by hand for the fake.
const unfulfilled: SharedOrder = {
  id: ORDER_ID,
  name: "#5902",
  email: "ana.example@example.com",
  customerFirstName: "Ana",
  processedDaysAgo: 3,
  currency: "PKR",
  lineItems: [
    { id: "gid://shopify/LineItem/51134664245435", title: "Canvas Tote", quantity: 1, unitPrice: "25.0" },
    { id: "gid://shopify/LineItem/51134664278203", title: "Ceramic Mug", quantity: 2, unitPrice: "18.0" },
  ],
  total: "61.0",
  totalRefunded: "0.0",
};
const fulfilled: SharedOrder = {
  ...unfulfilled,
  id: FULFILLED_ID,
  name: "#5901",
  fulfillmentStatus: "FULFILLED",
  lineItems: unfulfilled.lineItems.map((l) => ({ ...l, fulfilledQuantity: l.quantity })),
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const cancelPayload = (refund: boolean, orderId = ORDER_ID) =>
  buildCancelOrder({ actionId: ACTION_ID, ticketId: TICKET_ID, orderId, refund });

interface Recorded {
  writes: StoreWrites;
  requests: { query: string; variables: Record<string, unknown> }[];
}

/** Serves the recorded orderCancel, job and order responses. The order reads as cancelled once a poll said done. */
function recorded(opts: { jobDone?: boolean } = {}): Recorded {
  const requests: Recorded["requests"] = [];
  let cancelled = false;
  const transport: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    requests.push({ query, variables });
    if (query.includes("orderCancel(")) {
      if (variables.orderId === FULFILLED_ID) return json(cancelFulfilledAttempt.body);
      return json(variables.refundMethod ? cancelJob.body : cancelNoRefundJob.body);
    }
    if (query.includes("job(")) {
      if (opts.jobDone === false) return json({ data: { job: { id: variables.id, done: false } } });
      cancelled = true;
      return json(pollDone.body);
    }
    if (variables.id !== ORDER_ID) return json({ data: { order: null } });
    return json({ data: { order: { cancelledAt: cancelled ? "2026-12-14T00:04:23Z" : null } } });
  };
  const client = createShopifyClient(
    { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
    transport,
    undefined,
    { sleep: async () => {} },
  );
  return { writes: createShopifyWrites(client), requests };
}

const fake = (): StoreWrites =>
  createFakeStore({ now: new Date("2026-12-17T00:03:44Z"), extraOrders: [unfulfilled, fulfilled] });

describe.each<[string, () => { writes: StoreWrites }]>([
  ["in-memory fake", () => ({ writes: fake() })],
  ["real Shopify (recorded responses)", () => recorded()],
])("cancel contract: %s", (_label, make) => {
  it("starts a cancel and returns the Shopify job id", async () => {
    expect(await make().writes.startCancel(cancelPayload(true))).toMatch(/^gid:\/\/shopify\/Job\//);
  });

  it("starts a cancel without a refund the same way", async () => {
    expect(await make().writes.startCancel(cancelPayload(false))).toMatch(/^gid:\/\/shopify\/Job\//);
  });

  it("reports the order not cancelled before the job ran", async () => {
    expect(await make().writes.readCancelState(ORDER_ID)).toEqual({ cancelledAt: null });
  });

  it("reads the order as cancelled once the job is done", async () => {
    const { writes } = make();
    const jobId = await writes.startCancel(cancelPayload(true));
    // The recorded job was done by the first poll, the fake's after one look.
    let done = false;
    for (let i = 0; i < 3 && !done; i++) done = (await writes.pollJob(jobId)).done;
    expect(done).toBe(true);
    expect((await writes.readCancelState(ORDER_ID)).cancelledAt).toEqual(expect.any(String));
  });

  it("raises user_error for an order with outstanding fulfillments", async () => {
    await expect(make().writes.startCancel(cancelPayload(true, FULFILLED_ID))).rejects.toMatchObject({
      detail: { kind: "user_error", errors: [{ message: expect.stringContaining("outstanding fulfillments"), code: "INVALID" }] },
    });
  });

  it("reports not_found when reading the cancel state of an unknown order", async () => {
    await expect(make().writes.readCancelState(UNKNOWN_ID)).rejects.toMatchObject({ detail: { kind: "not_found" } });
  });
});

describe("real cancel implementation", () => {
  it("sends the stored variables unchanged in one orderCancel", async () => {
    const r = recorded();
    const payload = cancelPayload(true);
    await r.writes.startCancel(payload);
    expect(r.requests).toHaveLength(1);
    expect(r.requests[0]!.variables).toEqual(payload.variables);
  });

  it("sends no refundMethod for a cancel without a refund", async () => {
    const r = recorded();
    await r.writes.startCancel(cancelPayload(false));
    expect("refundMethod" in r.requests[0]!.variables).toBe(false);
  });

  it("returns the recorded job id", async () => {
    expect(await recorded().writes.startCancel(cancelPayload(true))).toBe(JOB_ID);
  });

  it("reports a job that is not done, and one that is", async () => {
    expect(await recorded({ jobDone: false }).writes.pollJob(JOB_ID)).toEqual({ done: false });
    expect(await recorded().writes.pollJob(JOB_ID)).toEqual({ done: true });
  });

  it("returns errors as they are, with no retry", async () => {
    const calls: string[] = [];
    const transport: typeof fetch = async (url, init) => {
      if (String(url).endsWith("/access_token")) return json({ access_token: "t", expires_in: 86400 });
      calls.push(String(init?.body));
      return json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] });
    };
    const client = createShopifyClient(
      { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
      transport, undefined, { sleep: async () => {} },
    );
    await expect(createShopifyWrites(client).startCancel(cancelPayload(true))).rejects.toMatchObject({
      detail: { kind: "throttled" },
    });
    expect(calls).toHaveLength(1);
  });

  it("raises unclear when the reply carries no job and no error", async () => {
    const transport: typeof fetch = async (url) =>
      String(url).endsWith("/access_token")
        ? json({ access_token: "t", expires_in: 86400 })
        : json({ data: { orderCancel: { job: null, orderCancelUserErrors: [] } } });
    const client = createShopifyClient(
      { storeDomain: "example-store.myshopify.com", clientId: "id", clientSecret: "secret", apiVersion: "2026-10" },
      transport, undefined, { sleep: async () => {} },
    );
    await expect(createShopifyWrites(client).startCancel(cancelPayload(true))).rejects.toMatchObject({
      detail: { kind: "unclear" },
    });
  });
});

describe("fake cancel behaviour", () => {
  it("has the job not done on the first look and done on the next", async () => {
    const f = fake();
    const jobId = await f.startCancel(cancelPayload(true));
    expect(await f.pollJob(jobId)).toEqual({ done: false });
    expect(await f.pollJob(jobId)).toEqual({ done: true });
  });

  it("cancels only when the job is done", async () => {
    const f = fake();
    const jobId = await f.startCancel(cancelPayload(false));
    expect(await f.readCancelState(ORDER_ID)).toEqual({ cancelledAt: null });
    await f.pollJob(jobId);
    await f.pollJob(jobId);
    expect(await f.readCancelState(ORDER_ID)).toEqual({ cancelledAt: "2026-12-17T00:03:44Z" });
  });

  it("refunds the whole order to the original payment when asked, and records it", async () => {
    const s = createFakeStore({ now: new Date("2026-12-17T00:03:44Z"), extraOrders: [unfulfilled] });
    const jobId = await s.startCancel(cancelPayload(true));
    await s.pollJob(jobId);
    await s.pollJob(jobId);
    const snap = await s.buildSnapshot(ORDER_ID);
    // As in the recorded cancelled order: nothing left to fulfill, every line refunded, unfulfilled counts unchanged.
    expect(snap).toMatchObject({ cancelReason: "CUSTOMER", financialStatus: "REFUNDED", fulfillmentStatus: "FULFILLMENT_NOT_REQUIRED" });
    expect(snap.lineItems.map((l) => [l.quantity, l.refundedQuantity, l.unfulfilledQuantity])).toEqual(
      snap.lineItems.map((l) => [l.quantity, l.quantity, l.quantity]),
    );
    expect(snap.totals.totalRefunded.amount).toBe("61.0");
    expect(snap.refunds).toMatchObject([{ note: "Order canceled", amount: { amount: "61.0" } }]);
  });

  it("leaves the order paid and unrefunded when cancelling without a refund", async () => {
    const s = createFakeStore({ now: new Date("2026-12-17T00:03:44Z"), extraOrders: [unfulfilled] });
    const jobId = await s.startCancel(cancelPayload(false));
    await s.pollJob(jobId);
    await s.pollJob(jobId);
    const snap = await s.buildSnapshot(ORDER_ID);
    expect(snap).toMatchObject({ cancelReason: "CUSTOMER", financialStatus: "PAID" });
    expect(snap.totals.totalRefunded.amount).toBe("0.0");
    expect(snap.refunds).toEqual([]);
  });

  it("raises not_found when polling an unknown job", async () => {
    await expect(fake().pollJob("gid://shopify/Job/none")).rejects.toMatchObject({ detail: { kind: "not_found" } });
  });

  it("fails as unreachable on request, cancelling nothing", async () => {
    const f = createFakeStore({ now: new Date(), extraOrders: [unfulfilled], unreachable: { startCancel: true } });
    await expect(f.startCancel(cancelPayload(true))).rejects.toMatchObject({ detail: { kind: "unreachable" } });
    expect(await f.readCancelState(ORDER_ID)).toEqual({ cancelledAt: null });
  });
});
