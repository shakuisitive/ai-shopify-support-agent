import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter } from "../inbox/local-adapter";
import { syncInbox } from "../inbox/sync";
import { auditTrailForTicket } from "../ledger/audit-entries";
import type { Tracing } from "../ledger/tracing";
import { buildSendReply, buildUpdateShippingAddress } from "../store/actions";
import { StoreError } from "../store/errors";
import { createFakeStore, type FakeStoreOptions } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { moveAction } from "./actions";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import { decideRun, type Decision } from "./decide-run";
import { actionsOf, anOperator, cannedResult, customerWrites, REFUND_REPLY, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";
import { supersedeWaitingActions } from "./supersede";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const INBOX = "support@demo-store.test";
const TRACE = { traceId: "0193f1c2-7a4b-7c3d-9e8f-0a1b2c3d4e5f", traceUrl: "https://laminar.test/traces/1" };

/** The order the canned refund Run plans on, so the fake store can run its refund. */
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
};

/** An Approval Run that moves order #5002 to a new address and tells Grace. */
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
        orderId: "gid://shopify/Order/5002",
        address: { address1: "12 Elm Street", address2: null, city: "Albany", provinceCode: "NY", zip: "12207", countryCode: "US" },
      }),
      buildSendReply({ actionId: crypto.randomUUID(), ticketId, text: "Hi Grace, your order now goes to 12 Elm Street." }),
    ],
  });

let threads = 0;

/** Grace writes on a new thread and a Run with `build`'s result is recorded on it; returns both ids. */
async function ticketWithRun(build: Parameters<typeof runWith>[2]) {
  threads += 1;
  const ticketId = await customerWrites(db(), `execute-${threads}`, at(0));
  const runId = await runWith(db(), ticketId, build, at(10));
  return { ticketId, runId };
}

/**
 * The executor's outside world: the fake store (writes recorded), the connected local Inbox and a
 * tracer. Re-reading the order gives the Snapshot these Runs planned on, so their plans stay fresh.
 */
async function world(storeOptions: Pick<FakeStoreOptions, "unreachable" | "unclear"> = {}) {
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder], ...storeOptions });
  const logged: string[] = [];
  const writes: { op: string; payload: unknown }[] = [];
  const spans: { name: string; sessionId: string }[] = [];
  const tracing: Pick<Tracing, "withTrace"> = {
    withTrace: async (span, work) => {
      spans.push(span);
      return { value: await work(TRACE), trace: TRACE };
    },
  };
  const deps: ExecuteRunDeps = {
    db: db(),
    store: {
      ...store,
      buildSnapshot: async () => snapshotOf(),
      createRefund: async (payload) => (writes.push({ op: "createRefund", payload }), store.createRefund(payload)),
      updateShippingAddress: async (payload) => (writes.push({ op: "updateShippingAddress", payload }), store.updateShippingAddress(payload)),
    },
    inbox: adapter,
    jobs: recordingJobs().jobs,
    now: () => at(60),
    timeZone: "America/New_York",
    policyConfig,
    tracing,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    log: (line) => logged.push(line),
  };
  return { deps, adapter, writes, spans, logged };
}

/** An Operator's decision on the Run, as the decision bar makes it. */
async function decide(runId: string, decision: Decision = { kind: "approve" }) {
  const operator = await anOperator(db());
  const result = await decideRun({ db: db(), runId, operatorId: operator.operatorId, decision, now: at(30), jobs: recordingJobs().jobs });
  if (!result.ok) throw new Error(`decision refused: ${result.why}`);
}

async function ticketOf(ticketId: string) {
  const [row] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
  return row!;
}

const outboundOf = (ticketId: string) =>
  db()
    .select({ gmailMessageId: messages.gmailMessageId, actionId: messages.actionId, internalDate: messages.internalDate, text: messages.newContent })
    .from(messages)
    .where(eq(messages.ticketId, ticketId))
    .then((rows) => rows.filter((m) => m.actionId !== null));

describe("executeRun", () => {
  it("sends a reply-only Auto Run's reply, stores it as one outbound Message with Gmail's time, and answers the Ticket", async () => {
    const { ticketId, runId } = await ticketWithRun(() => cannedResult());
    const { deps } = await world();

    await executeRun({ runId, deps });

    const [reply] = await actionsOf(db(), runId);
    expect(reply).toMatchObject({ kind: "send_reply", state: "succeeded" });
    expect(reply?.outsideRef).toBeTruthy();
    expect(await outboundOf(ticketId)).toEqual([
      { gmailMessageId: reply!.outsideRef, actionId: reply!.id, internalDate: at(60), text: "Your order #5002 shipped yesterday." },
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("sends an approved refund's stored payload byte for byte, then the reply, and answers the Ticket", async () => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps, writes } = await world();
    const [refund] = await actionsOf(db(), runId);

    await executeRun({ runId, deps });

    expect(writes.map((w) => w.op)).toEqual(["createRefund"]);
    expect(JSON.stringify(writes[0]!.payload)).toBe(refund!.payload);
    const [refunded, reply] = await actionsOf(db(), runId);
    expect(refunded).toMatchObject({ state: "succeeded", outsideRef: "gid://shopify/Refund/fake-1" });
    expect(reply).toMatchObject({ state: "succeeded" });
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([REFUND_REPLY]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("changes the address with the stored payload before the reply", async () => {
    const { ticketId, runId } = await ticketWithRun(addressResult);
    await decide(runId);
    const { deps, writes } = await world();
    const [change] = await actionsOf(db(), runId);

    await executeRun({ runId, deps });

    expect(writes.map((w) => [w.op, JSON.stringify(w.payload)])).toEqual([["updateShippingAddress", change!.payload]]);
    expect((await actionsOf(db(), runId)).map((a) => [a.kind, a.state])).toEqual([
      ["update_shipping_address", "succeeded"],
      ["send_reply", "succeeded"],
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("sends the Operator's edited reply in place of the draft", async () => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId, { kind: "approve_edited", text: "Hi Grace, the refund for both mugs is on its way. Sorry!" });
    const { deps } = await world();

    await executeRun({ runId, deps });

    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual(["Hi Grace, the refund for both mugs is on its way. Sorry!"]);
  });

  it("runs in a trace under the Ticket's session and puts the trace id on every audit entry it writes", async () => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps, spans } = await world();

    await executeRun({ runId, deps });

    expect(spans).toEqual([{ name: "execute-run", sessionId: ticketId }]);
    const byExecutor = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actor === "executor");
    // Claim and success for the refund and the reply, and the Ticket answered; same-time entries in any order.
    expect(byExecutor.map((e) => `${e.kind}:${e.fromState}->${e.toState}`).sort()).toEqual(
      [
        "action_state:approved->executing",
        "action_state:approved->executing",
        "action_state:executing->succeeded",
        "action_state:executing->succeeded",
        "ticket_status:executing->answered",
      ].sort(),
    );
    expect(byExecutor.every((e) => e.traceId === TRACE.traceId)).toBe(true);
  });

  it("doesn't store the reply again, or take it for an Operator's reply, when its copy comes back through the Inbox", async () => {
    const { ticketId, runId } = await ticketWithRun(() => cannedResult());
    const { deps, adapter } = await world();
    await executeRun({ runId, deps });

    await syncInbox({ db: db(), adapter, now: at(90), bodyMaxChars: 8000, onActivity: supersedeWaitingActions, log: () => undefined });

    expect(await outboundOf(ticketId)).toHaveLength(1);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered", statusChangedBy: "executor" });
  });

  it("stores nothing when Gmail's time can't be read, and the poller's copy brings the reply with its Action id", async () => {
    const { ticketId, runId } = await ticketWithRun(() => cannedResult());
    const { deps, adapter } = await world();
    const failingRead = { ...deps, inbox: { ...adapter, getSentInternalDate: async () => Promise.reject(new Error("read failed")) } };

    await executeRun({ runId, deps: failingRead });
    expect(await outboundOf(ticketId)).toEqual([]);
    const [reply] = await actionsOf(db(), runId);
    expect(reply).toMatchObject({ state: "succeeded" });

    await syncInbox({ db: db(), adapter, now: at(90), bodyMaxChars: 8000, onActivity: supersedeWaitingActions, log: () => undefined });
    expect(await outboundOf(ticketId)).toEqual([
      { gmailMessageId: reply!.outsideRef, actionId: reply!.id, internalDate: at(60), text: "Your order #5002 shipped yesterday." },
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered", statusChangedBy: "executor" });
  });

  it("withdraws the reply when the customer wrote after the Run's Message, and leaves the moved-on Ticket alone", async () => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps } = await world();
    await customerWrites(db(), `execute-${threads}`, at(40));

    await executeRun({ runId, deps });

    expect((await actionsOf(db(), runId)).map((a) => [a.kind, a.state, a.withdrawnBecause])).toEqual([
      ["refund_order", "succeeded", null],
      ["send_reply", "superseded", "new_message"],
    ]);
    expect(await outboundOf(ticketId)).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "processing" });
  });

  it("withdraws the reply for a customer Message no Run has read yet, even one stamped the same instant as the Run's", async () => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps } = await world();
    await customerWrites(db(), `execute-${threads}`, at(0));

    await executeRun({ runId, deps });

    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["succeeded", "superseded"]);
    expect(await outboundOf(ticketId)).toEqual([]);
  });

  it("makes one outside call per Action when two jobs run the same Run", async () => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps, writes } = await world();
    let sends = 0;
    const counted = { ...deps, inbox: { ...deps.inbox, send: (input: Parameters<typeof deps.inbox.send>[0]) => (sends++, deps.inbox.send(input)) } };

    await Promise.all([executeRun({ runId, deps: counted }), executeRun({ runId, deps: counted })]);

    expect(writes).toHaveLength(1);
    expect(sends).toBe(1);
    expect(await outboundOf(ticketId)).toHaveLength(1);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("exits without an outside call when nothing is approved, or when the change is still executing", async () => {
    const { runId: done } = await ticketWithRun(() => cannedResult());
    const { deps, writes } = await world();
    await executeRun({ runId: done, deps });
    expect(await executeRun({ runId: done, deps })).toEqual({ kind: "nothing_approved" });

    const { runId: cutOff } = await ticketWithRun(refundResult);
    await decide(cutOff);
    const [refund] = await actionsOf(db(), cutOff);
    await moveActionAs(refund!.id);
    expect(await executeRun({ runId: cutOff, deps })).toEqual({ kind: "in_progress" });
    expect(writes).toEqual([]);
    expect((await actionsOf(db(), cutOff)).map((a) => a.state)).toEqual(["executing", "approved"]);
  });

  it("knows no Run by a malformed or unknown id", async () => {
    const { deps } = await world();
    expect(await executeRun({ runId: "not-a-run", deps })).toEqual({ kind: "unknown_run" });
    expect(await executeRun({ runId: "0193f1c2-0000-7000-8000-0000000000ff", deps })).toEqual({ kind: "unknown_run" });
  });
});

/** Claims the Action as a job cut off mid-call would have left it. */
async function moveActionAs(actionId: string) {
  const moved = await moveAction({ db: db(), actionId, from: "approved", to: "executing", actor: { by: "executor" }, now: at(45) });
  if (!moved.moved) throw new Error("couldn't claim");
}

describe("executeRun when a write goes wrong", () => {
  /** Grace's approved refund, run once with the store's `createRefund` throwing `error`. */
  async function refundThatThrows(error: unknown) {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps, logged } = await world();
    const failing = { ...deps, store: { ...deps.store, createRefund: () => Promise.reject(error) } };
    expect(await executeRun({ runId, deps: failing })).toEqual({ kind: "ran" });
    return { ticketId, runId, logged };
  }

  const storeErrors: [string, unknown, { state: string; failureReasonCode: string | null; failureText: string }][] = [
    [
      "a user error",
      new StoreError({ kind: "user_error", errors: [{ message: "Refund exceeds the refundable amount" }] }),
      { state: "failed", failureReasonCode: null, failureText: "Refund exceeds the refundable amount" },
    ],
    ["refused access", new StoreError({ kind: "auth", message: "Access denied for refundCreate" }), { state: "failed", failureReasonCode: null, failureText: "Access denied for refundCreate" }],
    ["an unknown order", new StoreError({ kind: "not_found", what: "order" }), { state: "failed", failureReasonCode: null, failureText: "Shopify has no such order" }],
    [
      "a throttle",
      new StoreError({ kind: "throttled" }),
      { state: "failed", failureReasonCode: "store_unavailable", failureText: "Shopify throttled the request" },
    ],
    ["any other throw", new TypeError("fetch failed mid-request"), { state: "unknown", failureReasonCode: null, failureText: "fetch failed mid-request" }],
  ];

  it.each(storeErrors)("ends the refund in its mapped state after %s, withdraws the reply and hands the Ticket to the Operator", async (_name, error, expected) => {
    const { ticketId, runId, logged } = await refundThatThrows(error);

    const [refund, reply] = await actionsOf(db(), runId);
    expect(refund).toMatchObject(expected);
    expect(reply).toMatchObject({ state: "superseded", withdrawnBecause: "change_did_not_succeed" });
    expect(await outboundOf(ticketId)).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
    expect(logged.some((line) => line.includes(expected.failureText))).toBe(false);
  });

  it("fails a change whose request never left as the store unavailable, through the fake store's switch", async () => {
    const { ticketId, runId } = await ticketWithRun(addressResult);
    await decide(runId);
    const { deps } = await world({ unreachable: { updateShippingAddress: true } });

    await executeRun({ runId, deps });

    expect(await actionsOf(db(), runId)).toMatchObject([
      { state: "failed", failureReasonCode: "store_unavailable", failureText: "injected fault" },
      { state: "superseded" },
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("leaves an unclear address change the order doesn't show unknown", async () => {
    const { ticketId, runId } = await ticketWithRun(addressResult);
    await decide(runId);
    const { deps, logged } = await world({ unclear: { updateShippingAddress: { applied: false } } });

    await executeRun({ runId, deps });

    expect(await actionsOf(db(), runId)).toMatchObject([
      { state: "unknown", failureReasonCode: null, failureText: "injected fault: the answer was lost" },
      { state: "superseded" },
    ]);
    expect(await outboundOf(ticketId)).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
    expect(logged.some((line) => line.includes("the answer was lost"))).toBe(false);
  });

  it.each([
    ["clear", { state: "failed", failureReasonCode: null, failureText: "Gmail refused the reply" }],
    ["disconnected", { state: "failed", failureReasonCode: "inbox_disconnected", failureText: "The Inbox was disconnected when the reply was sent" }],
    ["unclear", { state: "unknown", failureReasonCode: null, failureText: "Gmail may or may not have sent the reply" }],
  ] as const)("ends a reply Gmail answers %s in its mapped state after the refund succeeded, and hands the Ticket to the Operator", async (kind, expected) => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps } = await world();
    const unsent = { ...deps, inbox: { ...deps.inbox, send: async () => ({ ok: false as const, kind }) } };

    await executeRun({ runId, deps: unsent });

    const [refund, reply] = await actionsOf(db(), runId);
    expect(refund).toMatchObject({ state: "succeeded" });
    expect(reply).toMatchObject(expected);
    expect(await outboundOf(ticketId)).toEqual([]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("leaves a reply unknown when its send throws, since it may have gone out", async () => {
    const { ticketId, runId } = await ticketWithRun(() => cannedResult());
    const { deps } = await world();
    const throwing = { ...deps, inbox: { ...deps.inbox, send: () => Promise.reject(new Error("socket closed")) } };

    await executeRun({ runId, deps: throwing });

    expect(await actionsOf(db(), runId)).toMatchObject([{ kind: "send_reply", state: "unknown", failureText: "socket closed" }]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "action_failed" });
  });

  it("sends the reply on the retried job after a throw before the reply's claim, without repeating the change", async () => {
    const { ticketId, runId } = await ticketWithRun(refundResult);
    await decide(runId);
    const { deps, writes } = await world();
    // The first job: the refund succeeds, then a transient throw comes before the reply is claimed.
    let thrown = false;
    const flaky = {
      ...deps,
      db: new Proxy(deps.db, {
        get(target, key, receiver) {
          if (key === "select" && writes.length === 1 && !thrown) {
            thrown = true;
            throw new Error("connection reset");
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      }),
    };
    await expect(executeRun({ runId, deps: flaky })).rejects.toThrow("connection reset");
    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["succeeded", "approved"]);

    await executeRun({ runId, deps });

    expect(writes).toHaveLength(1);
    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["succeeded", "succeeded"]);
    expect((await outboundOf(ticketId)).map((m) => m.text)).toEqual([REFUND_REPLY]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
  });

  it("writes an executor audit entry with the trace id for every state change of a failed change", async () => {
    const { ticketId } = await refundThatThrows(new StoreError({ kind: "auth", message: "Access denied" }));

    const byExecutor = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actor === "executor");
    // Same-time entries in any order.
    expect(byExecutor.map((e) => `${e.kind}:${e.fromState}->${e.toState}`).sort()).toEqual(
      [
        "action_state:approved->executing",
        "action_state:executing->failed",
        "action_state:approved->superseded",
        "ticket_status:executing->needs_operator",
      ].sort(),
    );
    expect(byExecutor.every((e) => e.traceId === TRACE.traceId)).toBe(true);
  });

  it("writes an executor audit entry for every state change of a failed reply", async () => {
    const { ticketId, runId } = await ticketWithRun(() => cannedResult());
    const { deps } = await world();
    await executeRun({ runId, deps: { ...deps, inbox: { ...deps.inbox, send: async () => ({ ok: false as const, kind: "clear" as const }) } } });

    const byExecutor = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.actor === "executor");
    expect(byExecutor.map((e) => `${e.kind}:${e.fromState}->${e.toState}`).sort()).toEqual(
      ["action_state:approved->executing", "action_state:executing->failed", "ticket_status:executing->needs_operator"].sort(),
    );
  });
});

describe("executeRun when a write goes wrong on a Ticket that has moved on", () => {
  it("ends the change failed and supersedes the reply, but leaves the Ticket's status alone", async () => {
    const { ticketId, runId } = await ticketWithRun(addressResult);
    await decide(runId);
    const { deps } = await world({ unreachable: { updateShippingAddress: true } });
    await customerWrites(db(), `execute-${threads}`, at(40));

    await executeRun({ runId, deps });

    expect((await actionsOf(db(), runId)).map((a) => a.state)).toEqual(["failed", "superseded"]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "processing" });
  });
});
