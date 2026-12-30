import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AgentResult } from "../agent/result";
import { messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { getRun } from "../ledger/runs";
import { untraced } from "../ledger/tracing";
import { buildRefundOrder, buildSendReply, buildUpdateShippingAddress } from "../store/actions";
import { createFakeStore, type FakeStoreOptions } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import type { Snapshot } from "../store/snapshot";
import { moveAction } from "./actions";
import { decideRun } from "./decide-run";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import { sweep } from "./sweep";
import { actionsOf, anOperator, cannedResult, customerWrites, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { sweepDepsFor } from "./testing/sweep-deps";

const db = useTestDb();
const T0 = new Date("2026-12-27T15:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const DAY = 24 * 60 * 60;
const TIME_ZONE = "America/New_York";
const INBOX = "support@demo-store.test";

/** Unfulfilled order #5002: the address change's order. */
const mugOrder: EmailedOrder = {
  id: "gid://shopify/Order/5002",
  name: "#5002",
  email: "grace@demo-store.test",
  customerFirstName: "Grace",
  processedDaysAgo: 5,
  currency: "USD",
  lineItems: [{ id: "gid://shopify/LineItem/1", title: "Ceramic Mug", quantity: 2, fulfilledQuantity: 0 }],
  total: "48.0",
  totalRefunded: "0.0",
  fulfillmentStatus: "UNFULFILLED",
  shippingAddress: {
    firstName: "Grace",
    lastName: "Lee",
    address1: "12 Harbour Street",
    address2: null,
    city: "Halifax",
    province: "Nova Scotia",
    provinceCode: "NS",
    zip: "B3H 1A1",
    country: "Canada",
    countryCode: "CA",
  },
  fulfillments: [],
};

/** Order #5091, delivered 25 days before the store's clock: inside the 30-day refund window then, outside ten days later. */
const towelOrder: EmailedOrder = {
  id: "gid://shopify/Order/5091",
  name: "#5091",
  email: "grace@demo-store.test",
  customerFirstName: "Grace",
  processedDaysAgo: 30,
  currency: "USD",
  lineItems: [{ id: "gid://shopify/LineItem/7", title: "Tea Towel", quantity: 1, fulfilledQuantity: 1, unfulfilledQuantity: 0 }],
  total: "12.0",
  totalRefunded: "0.0",
  fulfillmentStatus: "FULFILLED",
  fulfillments: [
    {
      id: "gid://shopify/Fulfillment/7",
      created: { daysAgo: 28 },
      status: "SUCCESS",
      displayStatus: "DELIVERED",
      carrier: "Parcelway",
      trackingNumber: "PW7",
      trackingUrl: null,
      estimatedDeliveryAt: null,
      delivered: { daysAgo: 25 },
      events: [{ status: "DELIVERED", at: { daysAgo: 25 }, message: null }],
    },
  ],
};

const NEW_ADDRESS = { address1: "12 Elm Street", address2: null, city: "Albany", provinceCode: "NY", zip: "12207", countryCode: "US" };

const addressPlan = (snapshot: Snapshot) => (ticketId: string) =>
  cannedResult({
    intents: ["address_change"],
    route: "approval",
    reasonCodes: ["mutating_action"],
    snapshot,
    actions: [
      buildUpdateShippingAddress({ actionId: crypto.randomUUID(), ticketId, orderId: mugOrder.id, address: NEW_ADDRESS }),
      buildSendReply({ actionId: crypto.randomUUID(), ticketId, text: "Hi Grace, your order now goes to 12 Elm Street." }),
    ],
  });

const refundPlan = (snapshot: Snapshot) => (ticketId: string) =>
  cannedResult({
    intents: ["refund_request"],
    route: "approval",
    reasonCodes: ["mutating_action"],
    snapshot,
    actions: [
      buildRefundOrder({
        actionId: crypto.randomUUID(),
        ticketId,
        orderId: towelOrder.id,
        preview: {
          amount: { amount: "12.00", currencyCode: "USD" },
          refundLineItems: [{ lineItemId: "gid://shopify/LineItem/7", title: "Tea Towel", quantity: 1 }],
          transactions: [{ kind: "SUGGESTED_REFUND", gateway: "bogus", parentId: "gid://shopify/OrderTransaction/7", amount: { amount: "12.00", currencyCode: "USD" } }],
        },
      }),
      buildSendReply({ actionId: crypto.randomUUID(), ticketId, text: "Hi Grace, your refund for the towel is on its way." }),
    ],
  });

/** A reply-only plan about order #5002 that waits for approval. */
const replyPlan = (snapshot: Snapshot | null, over: Partial<AgentResult> = {}) => () =>
  cannedResult({ route: "approval", reasonCodes: ["upset_customer"], snapshot, ...over });

let threads = 0;

/**
 * The fake store with both orders at T0, the connected local Inbox, a recording job port, and the
 * executor's deps with its clock at `executeAt`. `reads` overrides what the order looks like when re-read.
 */
async function world(options: { executeAt?: Date; store?: Pick<FakeStoreOptions, "unreachable">; reads?: (snapshot: Snapshot) => Snapshot } = {}) {
  const store = createFakeStore({ now: T0, timeZone: TIME_ZONE, extraOrders: [mugOrder, towelOrder], ...options.store });
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const jobs = recordingJobs();
  const writes: string[] = [];
  const reads: string[] = [];
  const deps: ExecuteRunDeps = {
    db: db(),
    store: {
      ...store,
      buildSnapshot: async (orderId) => {
        reads.push(orderId);
        const snapshot = await store.buildSnapshot(orderId);
        return options.reads ? options.reads(snapshot) : snapshot;
      },
      createRefund: async (payload) => (writes.push("createRefund"), store.createRefund(payload)),
      updateShippingAddress: async (payload) => (writes.push("updateShippingAddress"), store.updateShippingAddress(payload)),
      startCancel: async (payload) => (writes.push("startCancel"), store.startCancel(payload)),
    },
    inbox: adapter,
    jobs: jobs.jobs,
    now: () => options.executeAt ?? at(60),
    timeZone: TIME_ZONE,
    policyConfig,
    tracing: untraced,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: () => {},
  };
  /** The order as the Run reads it, before anything changes. */
  const snapshotOf = (orderId: string) => createFakeStore({ now: T0, timeZone: TIME_ZONE, extraOrders: [mugOrder, towelOrder] }).buildSnapshot(orderId);
  return { store, deps, sent: jobs.sent, writes, reads, snapshotOf };
}

/** Grace writes on a new thread, a Run with `build`'s result is recorded on it, and an Operator approves it. */
async function approvedRun(build: (ticketId: string) => AgentResult, start = at(10)) {
  threads += 1;
  const ticketId = await customerWrites(db(), `fresh-${threads}`, at(0));
  const runId = await runWith(db(), ticketId, build, start);
  await approve(runId);
  return { ticketId, runId };
}

async function approve(runId: string) {
  const operator = await anOperator(db());
  const result = await decideRun({ db: db(), runId, operatorId: operator.operatorId, decision: { kind: "approve" }, now: at(30), jobs: recordingJobs().jobs });
  if (!result.ok) throw new Error(`decision refused: ${result.why}`);
}

/** Someone moves order #5002 elsewhere in Shopify after the Run read it. */
const moveOrderElsewhere = (store: ReturnType<typeof createFakeStore>, ticketId: string) =>
  store.updateShippingAddress(
    buildUpdateShippingAddress({
      actionId: crypto.randomUUID(),
      ticketId,
      orderId: mugOrder.id,
      address: { address1: "1 Other Road", address2: null, city: "Boston", provinceCode: "MA", zip: "02108", countryCode: "US" },
    }),
  );

async function ticketOf(ticketId: string) {
  const [row] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
  return row!;
}

const outbound = (ticketId: string) =>
  db().select({ id: messages.id }).from(messages).where(eq(messages.ticketId, ticketId)).then((rows) => rows.length - 1);

const statesOf = async (runId: string) => (await actionsOf(db(), runId)).map((a) => [a.kind, a.state]);

describe("executeRun's freshness check", () => {
  it("makes every approved Action stale when the order changed since its Snapshot, calls nothing outside, and starts one fresh Run", async () => {
    const { store, deps, sent, writes, snapshotOf } = await world();
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));
    await moveOrderElsewhere(store, ticketId);

    expect(await executeRun({ runId, deps })).toEqual({ kind: "stale" });

    for (const action of await actionsOf(db(), runId)) {
      expect(action).toMatchObject({ state: "stale", changedFields: ["shippingAddress"], withdrawnBecause: "order_changed" });
    }
    expect(writes).toEqual([]);
    expect(await outbound(ticketId)).toBe(0);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "processing", statusReasonCode: null });
    expect(sent).toEqual([{ name: "processTicket", ticketId, startAfter: null }]);
    const trail = await auditTrailForTicket({ db: db(), ticketId });
    const staleMoves = trail.filter((e) => e.kind === "action_state" && e.toState === "stale");
    expect(staleMoves.map((e) => e.actor)).toEqual(["executor", "executor"]);
  });

  it("re-runs the agent on a stale plan with the earlier Run named, and hands a second stale plan to the Operator", async () => {
    const { store, deps, sent, writes, snapshotOf } = await world();
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));
    await moveOrderElsewhere(store, ticketId);
    await executeRun({ runId, deps });

    const rerunId = await runWith(db(), ticketId, addressPlan(await store.buildSnapshot(mugOrder.id)), at(40));
    expect(await getRun({ db: db(), runId: rerunId })).toMatchObject({ rerunOfRunId: runId, attempt: 1 });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "awaiting_approval" });
    await approve(rerunId);
    await store.updateShippingAddress(
      buildUpdateShippingAddress({ actionId: crypto.randomUUID(), ticketId, orderId: mugOrder.id, address: { ...NEW_ADDRESS, address1: "3 Third Way" } }),
    );
    sent.length = 0;

    expect(await executeRun({ runId: rerunId, deps })).toEqual({ kind: "stale" });

    expect(await statesOf(rerunId)).toEqual([["update_shipping_address", "stale"], ["send_reply", "stale"]]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "order_changed" });
    expect(sent).toEqual([]);
    expect(writes).toEqual([]);
    await expect(runWith(db(), ticketId, addressPlan(await snapshotOf(mugOrder.id)), at(50))).rejects.toThrow("no_work");
  });

  it("withdraws a refund whose window closed on the store's calendar while it waited", async () => {
    const { deps, writes, sent, snapshotOf } = await world({ executeAt: at(10 * DAY) });
    const { ticketId, runId } = await approvedRun(refundPlan(await snapshotOf(towelOrder.id)));

    await executeRun({ runId, deps });

    for (const action of await actionsOf(db(), runId)) {
      expect(action).toMatchObject({ state: "stale", changedFields: ["refundWindow"], withdrawnBecause: "refund_window_closed" });
    }
    expect(writes).toEqual([]);
    expect(sent).toEqual([{ name: "processTicket", ticketId, startAfter: null }]);
  });

  it("runs a refund still inside its window", async () => {
    const { deps, writes, snapshotOf } = await world({ executeAt: at(DAY) });
    const { ticketId, runId } = await approvedRun(refundPlan(await snapshotOf(towelOrder.id)));

    await executeRun({ runId, deps });

    expect(writes).toEqual(["createRefund"]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("withdraws a reply-only order-status plan when a new tracking event arrived, and checks a reply-only plan's order too", async () => {
    const outForDelivery = (s: Snapshot): Snapshot => ({
      ...s,
      fulfillments: s.fulfillments.map((f) => ({ ...f, events: [...f.events, { status: "CARRIER_PICKED_UP", happenedAt: at(30).toISOString(), message: null }] })),
    });
    const tracked = await world({ reads: outForDelivery });
    const statusRun = await approvedRun(replyPlan(await tracked.snapshotOf(towelOrder.id)));

    await executeRun({ runId: statusRun.runId, deps: tracked.deps });

    const [reply] = await actionsOf(db(), statusRun.runId);
    expect(reply).toMatchObject({ state: "stale", changedFields: ["latestTrackingEvent"], withdrawnBecause: "order_changed" });

    const moved = await world();
    const policyRun = await approvedRun(replyPlan(await moved.snapshotOf(mugOrder.id), { intents: ["policy_question"] }));
    await moveOrderElsewhere(moved.store, policyRun.ticketId);
    await executeRun({ runId: policyRun.runId, deps: moved.deps });
    expect(await actionsOf(db(), policyRun.runId)).toMatchObject([{ state: "stale", changedFields: ["shippingAddress"] }]);
  });

  it("sends a reply-only Approval plan with no Snapshot without reading the store", async () => {
    const { deps, reads } = await world();
    const { ticketId, runId } = await approvedRun(replyPlan(null, { intents: ["policy_question"] }));

    await executeRun({ runId, deps });

    expect(reads).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("skips the check for an Auto Run, whose facts are seconds old", async () => {
    const { store, deps, reads, snapshotOf } = await world();
    threads += 1;
    const ticketId = await customerWrites(db(), `fresh-${threads}`, at(0));
    const snapshot = await snapshotOf(mugOrder.id);
    const runId = await runWith(db(), ticketId, () => cannedResult({ intents: ["policy_question"], snapshot }), at(10));
    await moveOrderElsewhere(store, ticketId);

    await executeRun({ runId, deps });

    expect(reads).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("skips the check once an Action of the Run has been claimed, so a retried job never makes its own change stale", async () => {
    const { store, deps, reads, writes, snapshotOf } = await world();
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));
    // The change went out on an earlier job, which was cut off before the reply.
    const [change] = await actionsOf(db(), runId);
    const executor = { by: "executor" } as const;
    await moveAction({ db: db(), actionId: change!.id, from: "approved", to: "executing", actor: executor, now: at(40) });
    await store.updateShippingAddress(JSON.parse(change!.payload));
    await moveAction({ db: db(), actionId: change!.id, from: "executing", to: "succeeded", actor: executor, now: at(41) });

    await executeRun({ runId, deps });

    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
    expect(await statesOf(runId)).toEqual([["update_shipping_address", "succeeded"], ["send_reply", "succeeded"]]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("fails the Actions as the store unavailable when the order can't be re-read, and hands the Ticket to the Operator", async () => {
    const { deps, writes, sent, snapshotOf } = await world({ store: { unreachable: { buildSnapshot: true } } });
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));

    expect(await executeRun({ runId, deps })).toEqual({ kind: "order_unreadable" });

    for (const action of await actionsOf(db(), runId)) {
      expect(action).toMatchObject({ state: "failed", failureReasonCode: "store_unavailable", claimedAt: null });
    }
    expect(writes).toEqual([]);
    expect(sent).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });
});

describe("the stale re-run's pickup", () => {
  it("is sent again by the sweep for a Ticket whose latest plan went stale with no re-run yet", async () => {
    const { store, deps, snapshotOf } = await world();
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));
    await moveOrderElsewhere(store, ticketId);
    await executeRun({ runId, deps });
    const swept = recordingJobs();

    await sweep(sweepDepsFor({ db: db(), jobs: swept.jobs, now: at(30) }));
    expect(swept.sent).toContainEqual({ name: "processTicket", ticketId, startAfter: null });

    await runWith(db(), ticketId, addressPlan(await store.buildSnapshot(mugOrder.id)), at(40));
    const after = recordingJobs();
    await sweep(sweepDepsFor({ db: db(), jobs: after.jobs, now: at(50) }));
    expect(after.sent.filter((job) => job.name === "processTicket" && job.ticketId === ticketId)).toEqual([]);
  });

  it("keeps the earlier Run named across a re-run's store-outage attempts", async () => {
    const { store, deps, snapshotOf } = await world();
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));
    await moveOrderElsewhere(store, ticketId);
    await executeRun({ runId, deps });
    const outage = () => cannedResult({ route: "escalate", reasonCodes: ["store_unavailable"], draft: null, retryable: true, outcome: "store_unavailable" });

    const first = await runWith(db(), ticketId, outage, at(40));
    expect(await ticketOf(ticketId)).toMatchObject({ status: "processing" });
    const second = await runWith(db(), ticketId, addressPlan(await store.buildSnapshot(mugOrder.id)), at(40 + 120));

    expect(await getRun({ db: db(), runId: first })).toMatchObject({ rerunOfRunId: runId, attempt: 1 });
    expect(await getRun({ db: db(), runId: second })).toMatchObject({ rerunOfRunId: runId, attempt: 2 });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "awaiting_approval" });
  });
});

describe("executeRun's freshness check on a held Auto plan", () => {
  it("checks an Auto plan that waited for approval behind an earlier failure, since its facts are no longer seconds old", async () => {
    let orderMoved = false;
    const moved = (s: Snapshot): Snapshot => (orderMoved ? { ...s, returnStatus: "RETURN_REQUESTED" } : s);
    const { deps, snapshotOf } = await world({ store: { unreachable: { updateShippingAddress: true } }, reads: moved });
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));
    await executeRun({ runId, deps });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });

    // Grace writes again; the Auto plan is held for approval while the failed change is unsettled.
    await customerWrites(db(), `fresh-${threads}`, at(100));
    const snapshot = await snapshotOf(mugOrder.id);
    const heldId = await runWith(db(), ticketId, () => cannedResult({ intents: ["policy_question"], snapshot }), at(110));
    expect(await ticketOf(ticketId)).toMatchObject({ status: "awaiting_approval" });
    await approve(heldId);
    orderMoved = true;

    expect(await executeRun({ runId: heldId, deps })).toEqual({ kind: "stale" });
    expect(await actionsOf(db(), heldId)).toMatchObject([{ state: "stale", changedFields: ["returnStatus"] }]);
  });
});

describe("the stale re-run's limits", () => {
  it("doesn't count a Run that reads a new customer Message as the re-run, so its own stale plan gets a fresh Run too", async () => {
    const { store, deps, snapshotOf } = await world();
    const { ticketId, runId } = await approvedRun(addressPlan(await snapshotOf(mugOrder.id)));
    await moveOrderElsewhere(store, ticketId);
    await executeRun({ runId, deps });
    await customerWrites(db(), `fresh-${threads}`, at(35));

    const next = await runWith(db(), ticketId, addressPlan(await store.buildSnapshot(mugOrder.id)), at(40));

    expect(await getRun({ db: db(), runId: next })).toMatchObject({ rerunOfRunId: null });
  });
});
