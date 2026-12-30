import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { auditTrailForTicket } from "../ledger/audit-entries";
import type { Tracing } from "../ledger/tracing";
import { buildSendReply, buildUpdateShippingAddress } from "../store/actions";
import { StoreError } from "../store/errors";
import { createFakeStore, type FakeStoreOptions } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import type { RefundOrderPayload } from "../store/writes";
import { decideRun } from "./decide-run";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import { readReconcileResult, reconcileAction, type ReconcileDeps } from "./reconcile";
import { actionsOf, anOperator, cannedResult, customerWrites, REFUND_REPLY, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const HOUR = 3600;
const INBOX = "support@demo-store.test";
const TRACE = { traceId: "0193f1c2-7a4b-7c3d-9e8f-0a1b2c3d4e5f", traceUrl: "https://laminar.test/traces/1" };
const ADDRESS_REPLY = "Hi Grace, your order now goes to 12 Elm Street.";

/** Order #5002 as the canned Runs plan on it, unfulfilled, so the fake store can refund it and move it. */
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
  fulfillments: [],
  shippingAddress: {
    firstName: "Grace",
    lastName: "Lee",
    address1: "1 Old Road",
    address2: null,
    city: "Boston",
    province: "Massachusetts",
    provinceCode: "MA",
    zip: "02101",
    country: "United States",
    countryCode: "US",
  },
};

/** An Approval Run that moves order #5002 to 12 Elm Street, Albany, keeping Grace as the recipient, and tells her. */
const addressResult = (ticketId: string) =>
  cannedResult({
    intents: ["address_change"],
    route: "approval",
    reasonCodes: ["mutating_action"],
    snapshot: snapshotOf(),
    actions: [
      buildUpdateShippingAddress({
        actionId: crypto.randomUUID(),
        ticketId,
        orderId: mugOrder.id,
        address: { address1: "12 Elm Street", address2: null, city: "Albany", provinceCode: "NY", zip: "12207", countryCode: "US" },
      }),
      buildSendReply({ actionId: crypto.randomUUID(), ticketId, text: ADDRESS_REPLY }),
    ],
  });

let threads = 0;

/** Grace writes on a new thread, a Run with `build`'s result is recorded and an Operator approves it. */
async function approved(build: Parameters<typeof runWith>[2]) {
  threads += 1;
  const ticketId = await customerWrites(db(), `reconcile-${threads}`, at(0));
  const runId = await runWith(db(), ticketId, build, at(10));
  const operator = await anOperator(db());
  const decided = await decideRun({ db: db(), runId, operatorId: operator.operatorId, decision: { kind: "approve" }, now: at(30), jobs: recordingJobs().jobs });
  if (!decided.ok) throw new Error(`decision refused: ${decided.why}`);
  return { ticketId, runId };
}

/**
 * The fake store (refunds recorded as sent), the connected local Inbox, a recording job port and a
 * tracer; the clock is set per call. Re-reading the order gives the planned Snapshot, so plans stay fresh.
 */
async function world(storeOptions: Pick<FakeStoreOptions, "unreachable" | "unclear"> = {}) {
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder], ...storeOptions });
  const refunds: RefundOrderPayload[] = [];
  const logged: string[] = [];
  const tracing: Pick<Tracing, "withTrace"> = { withTrace: async (_span, work) => ({ value: await work(TRACE), trace: TRACE }) };
  let clock = at(60);
  const execute: ExecuteRunDeps = {
    db: db(),
    store: {
      ...store,
      buildSnapshot: async () => snapshotOf(),
      createRefund: async (payload) => (refunds.push(payload), store.createRefund(payload)),
    },
    inbox: adapter,
    jobs: recordingJobs().jobs,
    now: () => clock,
    timeZone: "America/New_York",
    policyConfig,
    tracing,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: (line) => logged.push(line),
  };
  const reconcile: ReconcileDeps = {
    db: db(),
    store: execute.store,
    inbox: adapter,
    now: () => clock,
    tracing,
    bodyMaxChars: 8000,
    log: (line) => logged.push(line),
  };
  const setClock = (when: Date) => {
    clock = when;
  };
  return { store, adapter, execute, reconcile, refunds, logged, setClock };
}

async function ticketOf(ticketId: string) {
  const [row] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
  return row!;
}

const outboundOf = (ticketId: string) =>
  db()
    .select({ gmailMessageId: messages.gmailMessageId, actionId: messages.actionId, text: messages.newContent })
    .from(messages)
    .where(eq(messages.ticketId, ticketId))
    .then((rows) => rows.filter((m) => m.actionId !== null));

/** The `action_state` audit entries of one Action, as from → to by actor (order-free: same-millisecond entries come back in any order). */
async function movesOf(ticketId: string, actionId: string) {
  const trail = await auditTrailForTicket({ db: db(), ticketId });
  return trail.filter((e) => e.kind === "action_state" && e.actionId === actionId).map((e) => `${e.fromState ?? "-"}→${e.toState} by ${e.actor}`);
}

describe("executeRun reconciles an unclear change at once", () => {
  it("confirms an address change the order now shows, by the location fields, and sends the reply", async () => {
    const { ticketId, runId } = await approved(addressResult);
    const w = await world({ unclear: { updateShippingAddress: { applied: true } } });

    expect(await executeRun({ runId, deps: w.execute })).toEqual({ kind: "ran" });

    const [change, reply] = await actionsOf(db(), runId);
    expect(change).toMatchObject({ state: "succeeded", reconcileResult: { checkedAt: at(60).toISOString(), outcome: "confirmed" } });
    expect(reply!.state).toBe("succeeded");
    expect(await movesOf(ticketId, change!.id)).toEqual(expect.arrayContaining(["executing→unknown by executor", "unknown→succeeded by reconcile"]));
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([ADDRESS_REPLY]);
    expect((await ticketOf(ticketId)).status).toBe("answered");
  });
});

describe("executeRun when reconcile can't confirm a change at once", () => {
  it("keeps an address change the order doesn't show unknown with what was read, withdraws the reply and hands the Ticket over", async () => {
    const { ticketId, runId } = await approved(addressResult);
    const w = await world({ unclear: { updateShippingAddress: { applied: false } } });

    await executeRun({ runId, deps: w.execute });

    const [change, reply] = await actionsOf(db(), runId);
    expect(change).toMatchObject({
      state: "unknown",
      reconcileResult: {
        checkedAt: at(60).toISOString(),
        outcome: "not_confirmed",
        read: "The order's shipping address is 2207 Larkspur Lane, Sacramento, CA 95818, US",
      },
    });
    expect(reply!.state).toBe("superseded");
    expect(await outboundOf(ticketId)).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("says it couldn't check when the order can't be read, and logs no store words", async () => {
    const { ticketId, runId } = await approved(addressResult);
    const w = await world({ unclear: { updateShippingAddress: { applied: true } }, unreachable: { readShippingAddress: true } });

    await executeRun({ runId, deps: w.execute });

    const [change] = await actionsOf(db(), runId);
    expect(change).toMatchObject({ state: "unknown", reconcileResult: { outcome: "couldnt_check", read: "Couldn't check: injected fault" } });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
    expect(w.logged.some((line) => line.includes("couldn't check") && !line.includes("injected fault"))).toBe(true);
  });
});

describe("reconciling a refund", () => {
  /** Shopify makes the refund but its first answer is lost; later sends get their answer. */
  function firstAnswerLost(w: Awaited<ReturnType<typeof world>>) {
    let lost = 1;
    return {
      ...w.execute,
      store: {
        ...w.execute.store,
        createRefund: async (payload: RefundOrderPayload) => {
          const made = await w.execute.store.createRefund(payload);
          if (lost-- > 0) throw new StoreError({ kind: "unclear", message: "the answer was lost" });
          return made;
        },
      },
    };
  }

  it("resends the stored payload byte for byte with the same key inside 24 hours, and takes the refund back as confirmed", async () => {
    const { ticketId, runId } = await approved(refundResult);
    const w = await world();

    await executeRun({ runId, deps: firstAnswerLost(w) });

    const [refund, reply] = await actionsOf(db(), runId);
    expect(w.refunds).toHaveLength(2);
    for (const sent of w.refunds) expect(JSON.stringify(sent)).toBe(refund!.payload);
    expect(refund).toMatchObject({
      state: "succeeded",
      outsideRef: "gid://shopify/Refund/fake-1",
      reconcileResult: { outcome: "confirmed", read: "Sent again with the same key, Shopify confirmed the refund" },
    });
    expect(await w.store.findRefundsByNote(mugOrder.id, refund!.id)).toHaveLength(1);
    expect(reply!.state).toBe("succeeded");
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([REFUND_REPLY]);
    expect((await ticketOf(ticketId)).status).toBe("answered");
  });

  it("after 24 hours only looks for the refund by the Action id in its note, and never resends", async () => {
    const { runId } = await approved(refundResult);
    const w = await world({ unclear: { createRefund: { applied: true } }, unreachable: { createRefund: false } });
    // Inside the window the resend's answer is lost too, so it stays unknown and couldn't be checked.
    await executeRun({ runId, deps: w.execute });
    const [unknown] = await actionsOf(db(), runId);
    expect(unknown).toMatchObject({ state: "unknown", reconcileResult: { outcome: "couldnt_check" } });
    const sentBefore = w.refunds.length;

    w.setClock(new Date(unknown!.claimedAt!.getTime() + 24 * HOUR * 1000));
    expect(await reconcileAction({ actionId: unknown!.id, deps: w.reconcile })).toEqual({ kind: "confirmed" });

    expect(w.refunds).toHaveLength(sentBefore);
    const [refund] = await actionsOf(db(), runId);
    expect(refund).toMatchObject({
      state: "succeeded",
      outsideRef: "gid://shopify/Refund/fake-1",
      reconcileResult: { outcome: "confirmed", read: "The order has the refund this Action made" },
    });
  });

  it("after 24 hours leaves a refund the order doesn't carry unknown, never resending it", async () => {
    const { ticketId, runId } = await approved(refundResult);
    const w = await world({ unclear: { createRefund: { applied: false } } });
    await executeRun({ runId, deps: w.execute });
    const [unknown] = await actionsOf(db(), runId);
    const sentBefore = w.refunds.length;

    w.setClock(new Date(unknown!.claimedAt!.getTime() + 25 * HOUR * 1000));
    expect(await reconcileAction({ actionId: unknown!.id, deps: w.reconcile })).toEqual({ kind: "not_confirmed" });

    expect(w.refunds).toHaveLength(sentBefore);
    expect((await actionsOf(db(), runId))[0]).toMatchObject({
      state: "unknown",
      reconcileResult: { outcome: "not_confirmed", read: "The order has no refund from this Action" },
    });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });
});

describe("readReconcileResult", () => {
  it("reads a refund check stored with Shopify's refund ids in plain words", () => {
    const stored = (read: string) => readReconcileResult({ checkedAt: "2026-12-27T09:00:00.000Z", outcome: "confirmed", read })?.read;
    expect(stored("Resent with the same key, Shopify returned refund gid://shopify/Refund/991")).toBe(
      "Sent again with the same key, Shopify confirmed the refund",
    );
    expect(stored("The order has refund gid://shopify/Refund/991 with this Action's id in its note")).toBe(
      "The order has the refund this Action made",
    );
    expect(stored("The order has no refund with this Action's id in its note")).toBe("The order has no refund from this Action");
    expect(stored("Shopify listed gid://shopify/Refund/991 twice")).toBe("Shopify listed a refund twice");
    expect(stored("The order is not cancelled")).toBe("The order is not cancelled");
  });
});

describe("reconciling a reply", () => {
  it("confirms a reply whose Action id is in the thread, and stores it once as an outbound Message", async () => {
    threads += 1;
    const ticketId = await customerWrites(db(), `reconcile-${threads}`, at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(10));
    const w = await world();
    // Gmail sends it, but the answer is lost.
    const lost = { ...w.execute, inbox: { ...w.adapter, send: async (input: Parameters<typeof w.adapter.send>[0]) => (await w.adapter.send(input), { ok: false as const, kind: "unclear" as const }) } };

    await executeRun({ runId, deps: lost });

    const [reply] = await actionsOf(db(), runId);
    const [inThread] = (await w.adapter.listThreadActionIds(`reconcile-${threads}`)).filter((m) => m.actionId === reply!.id);
    expect(reply).toMatchObject({ state: "succeeded", outsideRef: inThread!.messageId, reconcileResult: { outcome: "confirmed" } });
    expect(await outboundOf(ticketId)).toEqual([{ gmailMessageId: inThread!.messageId, actionId: reply!.id, text: "Your order #5002 shipped yesterday." }]);
    expect((await ticketOf(ticketId)).status).toBe("answered");

    // A second check finds it settled and stores nothing more.
    expect(await reconcileAction({ actionId: reply!.id, deps: w.reconcile })).toEqual({ kind: "not_unknown" });
    expect(await outboundOf(ticketId)).toHaveLength(1);
  });

  it("says it couldn't check when Gmail can't list the thread, and keeps the reply unknown", async () => {
    threads += 1;
    const ticketId = await customerWrites(db(), `reconcile-${threads}`, at(0));
    const runId = await runWith(db(), ticketId, () => cannedResult(), at(10));
    const w = await world();
    const down = {
      ...w.execute,
      inbox: { ...w.adapter, send: async () => ({ ok: false as const, kind: "unclear" as const }), listThreadActionIds: () => Promise.reject(new Error("Gmail is down")) },
    };

    await executeRun({ runId, deps: down });

    expect((await actionsOf(db(), runId))[0]).toMatchObject({ state: "unknown", reconcileResult: { outcome: "couldnt_check", read: "Couldn't check: Gmail is down" } });
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });
});

describe("reconcileAction", () => {
  it("never moves an Action to failed: a read that finds nothing leaves it unknown, with no audit entry of its own", async () => {
    const { ticketId, runId } = await approved(addressResult);
    const w = await world({ unclear: { updateShippingAddress: { applied: false } } });
    await executeRun({ runId, deps: w.execute });
    const [change] = await actionsOf(db(), runId);

    w.setClock(at(600));
    expect(await reconcileAction({ actionId: change!.id, deps: w.reconcile })).toEqual({ kind: "not_confirmed" });

    expect((await actionsOf(db(), runId))[0]).toMatchObject({ state: "unknown", reconcileResult: { checkedAt: at(600).toISOString(), outcome: "not_confirmed" } });
    expect(await movesOf(ticketId, change!.id)).toEqual(expect.arrayContaining(["approved→executing by executor", "executing→unknown by executor"]));
    expect(await movesOf(ticketId, change!.id)).toHaveLength(4);
  });

  it("checks nothing for an Action that isn't unknown, or an id it doesn't know", async () => {
    const { runId } = await approved(addressResult);
    const w = await world();
    const [change] = await actionsOf(db(), runId);

    expect(await reconcileAction({ actionId: change!.id, deps: w.reconcile })).toEqual({ kind: "not_unknown" });
    expect(await reconcileAction({ actionId: "not-a-uuid", deps: w.reconcile })).toEqual({ kind: "unknown_action" });
    expect(await reconcileAction({ actionId: crypto.randomUUID(), deps: w.reconcile })).toEqual({ kind: "unknown_action" });
  });
});
