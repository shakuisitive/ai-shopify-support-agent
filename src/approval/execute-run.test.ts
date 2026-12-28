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
import { createFakeStore } from "../store/fake";
import { moveAction } from "./actions";
import { executeRun, type ExecuteRunDeps } from "./execute-run";
import { decideRun, type Decision } from "./decide-run";
import { actionsOf, anOperator, cannedResult, customerWrites, REFUND_REPLY, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";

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

/** The executor's outside world: the fake store (writes recorded), the connected local Inbox and a tracer. */
async function world() {
  const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => at(60) });
  await connectLocalInbox({ db: db(), adapter, now: at(0) });
  const store = createFakeStore({ now: T0, extraOrders: [mugOrder] });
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
      createRefund: async (payload) => (writes.push({ op: "createRefund", payload }), store.createRefund(payload)),
      updateShippingAddress: async (payload) => (writes.push({ op: "updateShippingAddress", payload }), store.updateShippingAddress(payload)),
    },
    inbox: adapter,
    now: () => at(60),
    tracing,
    bodyMaxChars: 8000,
    log: () => undefined,
  };
  return { deps, adapter, writes, spans };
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

    await syncInbox({ db: db(), adapter, now: at(90), bodyMaxChars: 8000, log: () => undefined });

    expect(await outboundOf(ticketId)).toHaveLength(1);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered", statusChangedBy: "executor" });
  });

  it("stores nothing when Gmail's time can't be read, and the poller's copy brings the reply with its Action id", async () => {
    const { ticketId, runId } = await ticketWithRun(() => cannedResult());
    const { deps, adapter } = await world();
    const failingRead = { ...deps, inbox: { send: adapter.send, getSentInternalDate: async () => Promise.reject(new Error("read failed")) } };

    await executeRun({ runId, deps: failingRead });
    expect(await outboundOf(ticketId)).toEqual([]);
    const [reply] = await actionsOf(db(), runId);
    expect(reply).toMatchObject({ state: "succeeded" });

    await syncInbox({ db: db(), adapter, now: at(90), bodyMaxChars: 8000, log: () => undefined });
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
