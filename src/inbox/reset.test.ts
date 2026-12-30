import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createActions } from "../approval/actions";
import { useTestDb } from "../db/testing/test-db";
import { actions, auditEntries, inbox, localInboxMessages, messages, modelCalls, operators, runs, tickets } from "../db/schema";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { buildSendReply, serialisePayload } from "../store/actions";
import { getRun } from "../ledger/runs";
import { classifyCall, recordFailedRun } from "../ledger/testing/failed-run";
import { transitionTicketStatus } from "./status";
import { simulateEmail, type DevToolsSettings } from "./dev-tools";
import { markMessagesProcessed } from "./hand-off";
import { localInboxAdapter } from "./local-adapter";
import { getTicketThread, listTickets } from "./queries";
import { resetTicketData } from "./reset";
import { syncInbox } from "./sync";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const now = new Date("2026-12-25T10:00:00Z");
const later = new Date("2026-12-25T12:00:00Z");
const log = () => {};

const settings: DevToolsSettings = {
  DEV_TOOLS: true,
  NODE_ENV: "development",
  INBOX_ADAPTER: "local",
  LOCAL_INBOX_ADDRESS: "support@demo-store.test",
  INBOX_BODY_MAX_CHARS: 8000,
};

const adapter = () => localInboxAdapter({ db: db(), address: settings.LOCAL_INBOX_ADDRESS });

/** Stores one reply Action of the Run, waiting for approval, with its creation audit entry. */
async function addReplyAction(ticketId: string, runId: string, actionId: string) {
  await createActions({
    db: db(),
    runId,
    state: "awaiting_approval",
    actor: { by: "routing_rules" },
    now,
    actions: [{ id: actionId, ticketId, kind: "send_reply", seq: 1, payload: serialisePayload(buildSendReply({ actionId, ticketId, text: "It ships today." })) }],
  });
}

async function simulate(subject: string, replyToTicketId: string | null = null) {
  const result = await simulateEmail({
    db: db(),
    settings,
    now,
    log,
    onActivity: ignoreActivity,
    email: { fromAddress: "alice@demo-store.test", fromName: "Alice Morgan", subject, body: "Hello", replyToTicketId },
  });
  if (!result.ok) throw new Error(result.error);
  return result.ticketId;
}

/**
 * Fills every kind of Ticket data: a Ticket with a reply, a Run with a model call that handled its
 * Messages, an Action of that Run, and its audit trail. Also adds an Operator, recorded as having connected the Inbox, and
 * a token on the Inbox: settings a reset keeps.
 */
async function seedTicketData() {
  const ticketId = await simulate("Where is my order?");
  await simulate("Any news?", ticketId);
  const runId = "0193f9c0-0000-7000-8000-000000000004";
  await recordFailedRun({ db: db(), runId, ticketId, at: now, modelCalls: [classifyCall] });
  const thread = await getTicketThread({ db: db(), ticketId });
  await markMessagesProcessed({ db: db(), messageIds: thread!.messages.map((m) => m.id), runId, now });
  await addReplyAction(ticketId, runId, "0193f9c0-0000-7000-8000-0000000000c4");
  await transitionTicketStatus({
    db: db(),
    ticketId,
    from: "processing",
    to: "needs_operator",
    reasonCode: "classify_failed",
    actor: { by: "routing_rules" },
    now,
  });
  const [operator] = await db()
    .insert(operators)
    .values({ email: "dana@demo-store.test", name: "Dana", passwordHash: "not-a-real-hash" })
    .returning();
  await db()
    .update(inbox)
    .set({ connectedByOperatorId: operator!.id, refreshTokenEncrypted: Buffer.from("encrypted-token") })
    .where(sql`true`);
  return { ticketId, runId, operator: operator! };
}

async function rowCounts() {
  return {
    tickets: await db().$count(tickets),
    messages: await db().$count(messages),
    runs: await db().$count(runs),
    actions: await db().$count(actions),
    modelCalls: await db().$count(modelCalls),
    auditEntries: await db().$count(auditEntries),
    localInboxMessages: await db().$count(localInboxMessages),
    operators: await db().$count(operators),
  };
}

describe("resetTicketData", () => {
  it("leaves no Actions, Runs, model calls, audit entries, Messages or Tickets, and keeps Operators and the Inbox connection", async () => {
    const { operator } = await seedTicketData();
    const before = await rowCounts();
    expect(before).toEqual({ tickets: 1, messages: 2, runs: 1, actions: 1, modelCalls: 1, auditEntries: 3, localInboxMessages: 2, operators: 1 });
    const [inboxBefore] = await db().select().from(inbox);

    await resetTicketData({ db: db(), adapter: { currentHistoryPoint: async () => "4242" }, now: later });

    expect(await rowCounts()).toEqual({ tickets: 0, messages: 0, runs: 0, actions: 0, modelCalls: 0, auditEntries: 0, localInboxMessages: 0, operators: 1 });
    expect(await db().select().from(operators)).toEqual([operator]);
    const [inboxAfter] = await db().select().from(inbox);
    expect(inboxAfter).toEqual({ ...inboxBefore, historyPoint: "4242", lastIngestedInternalDate: later });
  });

  it("deletes every Ticket and Message, and later mail still arrives as new Tickets", async () => {
    const first = await simulate("Where is my order?");
    await simulate("Where is my order?", first);
    await simulate("Cancel please");

    await resetTicketData({ db: db(), adapter: adapter(), now: later });

    expect(await listTickets({ db: db() })).toEqual([]);
    expect(await getTicketThread({ db: db(), ticketId: first })).toBeNull();

    const fresh = await simulate("A new question");
    expect((await listTickets({ db: db() })).map((t) => t.id)).toEqual([fresh]);
    expect((await getTicketThread({ db: db(), ticketId: fresh }))?.messages).toHaveLength(1);
  });

  it("keeps the Inbox row and its token, moves the history point to the adapter's and the last ingested time to now", async () => {
    await simulate("Where is my order?");
    await db()
      .update(inbox)
      .set({ refreshTokenEncrypted: Buffer.from("encrypted-token") })
      .where(sql`true`);
    const pointBefore = await adapter().currentHistoryPoint();

    await resetTicketData({ db: db(), adapter: { currentHistoryPoint: async () => "4242" }, now: later });

    const [row] = await db().select().from(inbox);
    expect(row).toMatchObject({
      address: "support@demo-store.test",
      adapter: "local",
      state: "connected",
      historyPoint: "4242",
      lastIngestedInternalDate: later,
    });
    expect(Buffer.from(row!.refreshTokenEncrypted!).toString()).toBe("encrypted-token");
    expect(pointBefore).not.toBe("4242");
  });

  it("leaves nothing for the next sync to re-ingest", async () => {
    await simulate("Where is my order?");

    await resetTicketData({ db: db(), adapter: adapter(), now: later });
    const result = await syncInbox({ db: db(), adapter: adapter(), now: later, bodyMaxChars: 8000, onActivity: ignoreActivity, log });

    expect(result).toMatchObject({ outcome: "synced", ingested: 0, duplicate: 0 });
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("deletes recorded Runs and their model calls, including a Run that handled a Message", async () => {
    const ticketId = await simulate("Where is my order?");
    const runId = "0193f9c0-0000-7000-8000-000000000002";
    await recordFailedRun({ db: db(), runId, ticketId, at: now, modelCalls: [classifyCall] });
    const thread = await getTicketThread({ db: db(), ticketId });
    await markMessagesProcessed({ db: db(), messageIds: thread!.messages.map((m) => m.id), runId, now });

    await resetTicketData({ db: db(), adapter: adapter(), now: later });

    expect(await listTickets({ db: db() })).toEqual([]);
    expect(await getRun({ db: db(), runId })).toBeNull();
  });

  it("deletes the audit trail and Actions, including entries that name a Run and an Action", async () => {
    const ticketId = await simulate("Where is my order?");
    const runId = "0193f9c0-0000-7000-8000-000000000003";
    await recordFailedRun({ db: db(), runId, ticketId, at: now, modelCalls: [] });
    await transitionTicketStatus({
      db: db(),
      ticketId,
      from: "processing",
      to: "needs_operator",
      reasonCode: "classify_failed",
      actor: { by: "routing_rules" },
      now,
    });
    await addReplyAction(ticketId, runId, "0193f9c0-0000-7000-8000-0000000000c1");
    expect(await auditTrailForTicket({ db: db(), ticketId })).toHaveLength(3);

    await resetTicketData({ db: db(), adapter: adapter(), now: later });

    expect(await listTickets({ db: db() })).toEqual([]);
    expect(await db().select().from(auditEntries)).toEqual([]);
    expect(await db().select().from(actions)).toEqual([]);
  });

  it("works with no Inbox recorded", async () => {
    await resetTicketData({ db: db(), adapter: adapter(), now: later });

    expect(await db().select().from(inbox)).toEqual([]);
    expect(await db().select().from(tickets)).toEqual([]);
  });

  it("changes nothing when a delete fails part-way, after audit entries, Actions, model calls, Messages and Runs were already deleted", async () => {
    await db().execute(sql.raw("create table test_blockers (ticket_id uuid not null references tickets(id))"));
    const { ticketId, runId } = await seedTicketData();
    // Only the Tickets delete is blocked, so the deletes before it have already run when it fails.
    await db().execute(sql.raw(`insert into test_blockers values ('${ticketId}')`));
    const before = await rowCounts();
    const [inboxBefore] = await db().select().from(inbox);
    const trailBefore = await auditTrailForTicket({ db: db(), ticketId });

    try {
      await expect(resetTicketData({ db: db(), adapter: { currentHistoryPoint: async () => "4242" }, now: later })).rejects.toThrow();
      expect(await rowCounts()).toEqual(before);
      expect(await db().select().from(inbox)).toEqual([inboxBefore]);
      expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(trailBefore);
      expect(await getRun({ db: db(), runId })).not.toBeNull();
      expect((await getTicketThread({ db: db(), ticketId }))?.messages).toHaveLength(2);
    } finally {
      await db().execute(sql.raw("drop table test_blockers"));
    }
  });
});
