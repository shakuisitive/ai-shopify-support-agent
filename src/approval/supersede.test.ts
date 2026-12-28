import { randomUUIDv7 } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { simulateEmail } from "../inbox/dev-tools";
import type { OnActivity } from "../inbox/ingest";
import { connectLocalInbox, localInboxAdapter, queueLocalMessage } from "../inbox/local-adapter";
import { listTickets } from "../inbox/queries";
import { syncInbox } from "../inbox/sync";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { moveAction } from "./actions";
import { decideRun } from "./decide-run";
import { supersedeWaitingActions } from "./supersede";
import { actionsOf, anOperator, customerWrites, refundResult, runWith } from "./testing/canned-runs";
import { recordingJobs } from "./testing/recording-jobs";

const db = useTestDb();
const INBOX = "support@demo-store.test";
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

let threads = 0;

/** A Ticket whose refund Run (Actions created at 11) waits for the Operator, on its own thread. */
async function waitingRefund() {
  await connectInbox();
  threads += 1;
  const thread = `supersede-${threads}`;
  const ticketId = await customerWrites(db(), thread, at(0));
  const runId = await runWith(db(), ticketId, refundResult, at(10));
  return { thread, ticketId, runId };
}

const inboxAdapter = () => localInboxAdapter({ db: db(), address: INBOX });

/** Records the local Inbox from the mailbox's current point, so mail queued afterwards is read by the next sync. */
async function connectInbox() {
  await connectLocalInbox({ db: db(), adapter: inboxAdapter(), now: at(0) });
}

/** Grace writes again on `thread`. */
const customerFollowUp = (thread: string) => ({
  threadId: thread,
  labels: ["INBOX"],
  fromHeader: "Grace Lee <grace@demo-store.test>",
  toAddress: INBOX,
  subject: "Re: Refund please",
  textBody: "Actually, keep the mugs and send me new ones.",
  htmlBody: null,
  internalDate: at(40),
});

/** A reply from the store's address on `thread`: an Operator's from Gmail, or ours when it carries an Action id. */
const storeReply = (thread: string, actionId: string | null = null) => ({
  threadId: thread,
  labels: ["SENT"],
  fromHeader: `Demo Store <${INBOX}>`,
  toAddress: "grace@demo-store.test",
  subject: "Re: Refund please",
  textBody: "Hi Grace, I've sorted this out for you.",
  htmlBody: null,
  internalDate: at(40),
  actionId,
});

async function sync(onActivity: OnActivity = supersedeWaitingActions, now = at(50)) {
  return syncInbox({ db: db(), adapter: inboxAdapter(), now, bodyMaxChars: 8000, log: () => {}, onActivity });
}

async function ticketOf(ticketId: string) {
  const [row] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
  return row!;
}

const statesOf = async (runId: string) => (await actionsOf(db(), runId)).map((a) => [a.kind, a.state, a.withdrawnBecause]);

const awaitingQueue = async () => (await listTickets({ db: db(), queue: "awaiting_approval" })).map((t) => t.id);

describe("supersedeWaitingActions", () => {
  it("withdraws every waiting Action on the Ticket, the change included, as ingestion with the reason", async () => {
    const { ticketId, runId } = await waitingRefund();

    await db().transaction((tx) => supersedeWaitingActions({ db: tx, ticketId, because: "operator_reply", now: at(30) }));

    expect(await statesOf(runId)).toEqual([
      ["refund_order", "superseded", "operator_reply"],
      ["send_reply", "superseded", "operator_reply"],
    ]);
    const moves = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.kind === "action_state" && e.toState === "superseded");
    expect(moves.map((e) => [e.actor, e.fromState, e.at])).toEqual([
      ["ingestion", "awaiting_approval", at(30)],
      ["ingestion", "awaiting_approval", at(30)],
    ]);
  });

  it("leaves approved and executing Actions as they are", async () => {
    const { ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());
    await decideRun({ db: db(), runId, operatorId: olive.operatorId, decision: { kind: "approve" }, now: at(20), jobs: recordingJobs().jobs });
    const [refund] = await actionsOf(db(), runId);
    await moveAction({ db: db(), actionId: refund!.id, from: "approved", to: "executing", actor: { by: "executor" }, now: at(25) });

    await db().transaction((tx) => supersedeWaitingActions({ db: tx, ticketId, because: "new_message", now: at(30) }));

    expect(await statesOf(runId)).toEqual([
      ["refund_order", "executing", null],
      ["send_reply", "approved", null],
    ]);
  });
});

describe("new activity through the Inbox sync", () => {
  it("a new customer Message withdraws the waiting plan as it is stored, and the Ticket leaves Awaiting approval", async () => {
    const { thread, ticketId, runId } = await waitingRefund();
    expect(await awaitingQueue()).toContain(ticketId);
    await queueLocalMessage({ db: db(), message: customerFollowUp(thread) });

    await sync();

    expect(await statesOf(runId)).toEqual([
      ["refund_order", "superseded", "new_message"],
      ["send_reply", "superseded", "new_message"],
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "processing", statusChangedBy: "ingestion" });
    expect(await awaitingQueue()).not.toContain(ticketId);
  });

  it("an Operator's reply from Gmail withdraws the waiting plan, and the Ticket is answered", async () => {
    const { thread, ticketId, runId } = await waitingRefund();
    await queueLocalMessage({ db: db(), message: storeReply(thread) });

    await sync();

    expect(await statesOf(runId)).toEqual([
      ["refund_order", "superseded", "operator_reply"],
      ["send_reply", "superseded", "operator_reply"],
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "answered" });
    expect(await awaitingQueue()).not.toContain(ticketId);
  });

  it("a reply we sent coming back through the Inbox leaves the waiting plan alone", async () => {
    const { thread, ticketId, runId } = await waitingRefund();
    await queueLocalMessage({ db: db(), message: storeReply(thread, randomUUIDv7()) });

    await sync();

    expect(await statesOf(runId)).toEqual([
      ["refund_order", "awaiting_approval", null],
      ["send_reply", "awaiting_approval", null],
    ]);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "awaiting_approval" });
  });

  it("calls the hook for each new customer Message and Operator reply, and not for our own reply", async () => {
    await connectInbox();
    threads += 1;
    const thread = `supersede-${threads}`;
    await queueLocalMessage({ db: db(), message: { ...customerFollowUp(thread), internalDate: at(1) } });
    await queueLocalMessage({ db: db(), message: { ...storeReply(thread, randomUUIDv7()), internalDate: at(2) } });
    await queueLocalMessage({ db: db(), message: { ...storeReply(thread), internalDate: at(3) } });
    const calls: string[] = [];

    await sync(async ({ because }) => {
      calls.push(because);
    });

    expect(calls).toEqual(["new_message", "operator_reply"]);
  });

  it("a failed ingestion leaves the plan waiting and the Message unstored", async () => {
    const { thread, ticketId, runId } = await waitingRefund();
    await queueLocalMessage({ db: db(), message: customerFollowUp(thread) });
    const failsAfterSuperseding: OnActivity = async (input) => {
      await supersedeWaitingActions(input);
      throw new Error("ingestion failed");
    };

    await expect(sync(failsAfterSuperseding)).rejects.toThrow("ingestion failed");

    expect(await statesOf(runId)).toEqual([
      ["refund_order", "awaiting_approval", null],
      ["send_reply", "awaiting_approval", null],
    ]);
    expect(await db().select().from(messages).where(eq(messages.ticketId, ticketId))).toHaveLength(1);
    expect(await ticketOf(ticketId)).toMatchObject({ status: "awaiting_approval" });
  });
});

describe("new activity from the Simulate form", () => {
  it("a simulated customer reply withdraws the waiting plan, as Gmail mail does", async () => {
    const { ticketId, runId } = await waitingRefund();

    const result = await simulateEmail({
      db: db(),
      settings: { DEV_TOOLS: true, NODE_ENV: "test", INBOX_ADAPTER: "local", LOCAL_INBOX_ADDRESS: INBOX, INBOX_BODY_MAX_CHARS: 8000 },
      now: at(40),
      log: () => {},
      onActivity: supersedeWaitingActions,
      email: { fromAddress: "grace@demo-store.test", fromName: "Grace Lee", subject: "Re: Refund please", body: "Keep the mugs.", replyToTicketId: ticketId },
    });

    expect(result).toEqual({ ok: true, ticketId });
    expect(await statesOf(runId)).toEqual([
      ["refund_order", "superseded", "new_message"],
      ["send_reply", "superseded", "new_message"],
    ]);
  });
});

describe("approve against new activity", () => {
  it("withdrawn first: approving afterwards is refused as withdrawn, and nothing is approved", async () => {
    const { thread, runId } = await waitingRefund();
    const olive = await anOperator(db());
    await queueLocalMessage({ db: db(), message: customerFollowUp(thread) });
    await sync();

    const { jobs, sent } = recordingJobs();
    const result = await decideRun({ db: db(), runId, operatorId: olive.operatorId, decision: { kind: "approve" }, now: at(60), jobs });

    expect(result).toMatchObject({ ok: false, why: "withdrawn" });
    expect(sent).toEqual([]);
    expect((await statesOf(runId)).map(([, state]) => state)).toEqual(["superseded", "superseded"]);
  });

  it("approved first: the new Message leaves the approved Actions to run", async () => {
    const { thread, ticketId, runId } = await waitingRefund();
    const olive = await anOperator(db());
    const result = await decideRun({ db: db(), runId, operatorId: olive.operatorId, decision: { kind: "approve" }, now: at(30), jobs: recordingJobs().jobs });
    expect(result).toEqual({ ok: true });
    await queueLocalMessage({ db: db(), message: customerFollowUp(thread) });

    await sync();

    expect(await statesOf(runId)).toEqual([
      ["refund_order", "approved", null],
      ["send_reply", "approved", null],
    ]);
    const byIngestion = (await auditTrailForTicket({ db: db(), ticketId })).filter((e) => e.kind === "action_state" && e.actor === "ingestion");
    expect(byIngestion).toEqual([]);
  });
});
