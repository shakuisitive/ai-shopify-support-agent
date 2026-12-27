import { sql } from "drizzle-orm";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { priceTable } from "../config/prices";
import { useTestDb } from "../db/testing/test-db";
import { auditEntries, inbox, localInboxMessages, messages, modelCalls, operators, runs, tickets } from "../db/schema";
import { appendAuditEntry, auditTrailForTicket } from "../ledger/audit-entries";
import { getRun, recordRun } from "../ledger/runs";
import { transitionTicketStatus } from "./status";
import { simulateEmail, type DevToolsSettings } from "./dev-tools";
import { markMessagesProcessed } from "./hand-off";
import { localInboxAdapter } from "./local-adapter";
import { getTicketThread, listTickets } from "./queries";
import { registerTicketDataTable, resetTicketData } from "./reset";
import { syncInbox } from "./sync";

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

async function simulate(subject: string, replyToTicketId: string | null = null) {
  const result = await simulateEmail({
    db: db(),
    settings,
    now,
    log,
    email: { fromAddress: "alice@demo-store.test", fromName: "Alice Morgan", subject, body: "Hello", replyToTicketId },
  });
  if (!result.ok) throw new Error(result.error);
  return result.ticketId;
}

/** Records a Run that failed to classify, with one classify model call when `withModelCall` is set. */
async function recordFailedRun(ticketId: string, runId: string, withModelCall: boolean) {
  await recordRun({
    db: db(),
    runId,
    ticketId,
    result: {
      intents: [],
      confidence: null,
      extracted: null,
      flags: [],
      route: "escalate",
      reasonCodes: ["classify_failed"],
      snapshot: null,
      draft: null,
      toolCalls: [],
      toolResults: [],
      actions: [],
      modelCalls: withModelCall
        ? [{ role: "classify", modelId: "gpt-6-luna", attempt: 1, step: null, usage: undefined, elapsedMs: null }]
        : [],
      thresholdSides: null,
      retryable: false,
      outcome: "classify_failed",
    },
    startedAt: now,
    finishedAt: now,
    attempt: 1,
    trace: null,
    prices: priceTable,
  });
}

/**
 * Fills every kind of Ticket data: a Ticket with a reply, a Run with a model call that handled its
 * Messages, and its audit trail. Also adds an Operator, recorded as having connected the Inbox, and
 * a token on the Inbox: settings a reset keeps.
 */
async function seedLedger() {
  const ticketId = await simulate("Where is my order?");
  await simulate("Any news?", ticketId);
  const runId = "0193f9c0-0000-7000-8000-000000000004";
  await recordFailedRun(ticketId, runId, true);
  const thread = await getTicketThread({ db: db(), ticketId });
  await markMessagesProcessed({ db: db(), messageIds: thread!.messages.map((m) => m.id), runId, now });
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
    modelCalls: await db().$count(modelCalls),
    auditEntries: await db().$count(auditEntries),
    localInboxMessages: await db().$count(localInboxMessages),
    operators: await db().$count(operators),
  };
}

describe("resetTicketData", () => {
  it("leaves no Runs, model calls, audit entries, Messages or Tickets, and keeps Operators and the Inbox connection", async () => {
    const { operator } = await seedLedger();
    const before = await rowCounts();
    expect(before).toEqual({ tickets: 1, messages: 2, runs: 1, modelCalls: 1, auditEntries: 2, localInboxMessages: 2, operators: 1 });
    const [inboxBefore] = await db().select().from(inbox);

    await resetTicketData({ db: db(), adapter: { currentHistoryPoint: async () => "4242" }, now: later });

    expect(await rowCounts()).toEqual({ tickets: 0, messages: 0, runs: 0, modelCalls: 0, auditEntries: 0, localInboxMessages: 0, operators: 1 });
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
    const result = await syncInbox({ db: db(), adapter: adapter(), now: later, bodyMaxChars: 8000, log });

    expect(result).toMatchObject({ outcome: "synced", ingested: 0, duplicate: 0 });
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("deletes recorded Runs and their model calls, including a Run that handled a Message", async () => {
    const ticketId = await simulate("Where is my order?");
    const runId = "0193f9c0-0000-7000-8000-000000000002";
    await recordFailedRun(ticketId, runId, true);
    const thread = await getTicketThread({ db: db(), ticketId });
    await markMessagesProcessed({ db: db(), messageIds: thread!.messages.map((m) => m.id), runId, now });

    await resetTicketData({ db: db(), adapter: adapter(), now: later });

    expect(await listTickets({ db: db() })).toEqual([]);
    expect(await getRun({ db: db(), runId })).toBeNull();
  });

  it("deletes the audit trail, including entries that name a Run", async () => {
    const ticketId = await simulate("Where is my order?");
    const runId = "0193f9c0-0000-7000-8000-000000000003";
    await recordFailedRun(ticketId, runId, false);
    await transitionTicketStatus({
      db: db(),
      ticketId,
      from: "processing",
      to: "needs_operator",
      reasonCode: "classify_failed",
      actor: { by: "routing_rules" },
      now,
    });
    await appendAuditEntry({
      db: db(),
      entry: { kind: "action_state", at: now, ticketId, runId, actionId: "0193f9c0-0000-7000-8000-0000000000c1", actor: "routing_rules", fromState: null, toState: "awaiting_approval" },
    });
    expect(await auditTrailForTicket({ db: db(), ticketId })).toHaveLength(3);

    await resetTicketData({ db: db(), adapter: adapter(), now: later });

    expect(await listTickets({ db: db() })).toEqual([]);
    expect(await db().select().from(auditEntries)).toEqual([]);
  });

  it("works with no Inbox recorded", async () => {
    await resetTicketData({ db: db(), adapter: adapter(), now: later });

    expect(await db().select().from(inbox)).toEqual([]);
    expect(await db().select().from(tickets)).toEqual([]);
  });

  it("deletes a later module's registered tables first, so rows that point at Tickets don't block it", async () => {
    await db().execute(
      sql.raw("create table test_runs (id uuid primary key, ticket_id uuid not null references tickets(id), note text)"),
    );
    const testRuns = pgTable("test_runs", { id: uuid("id").primaryKey(), ticketId: uuid("ticket_id").notNull(), note: text("note") });
    const ticketId = await simulate("Where is my order?");
    await db().insert(testRuns).values({ id: "0193f9c0-0000-7000-8000-000000000001", ticketId, note: "a Run" });

    const unregister = registerTicketDataTable(testRuns);
    try {
      await resetTicketData({ db: db(), adapter: adapter(), now: later });
    } finally {
      unregister();
      await db().execute(sql.raw("drop table test_runs"));
    }

    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("changes nothing when a delete fails part-way, after the ledger, Messages and Runs were already deleted", async () => {
    await db().execute(sql.raw("create table test_blockers (ticket_id uuid not null references tickets(id))"));
    const { ticketId, runId } = await seedLedger();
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
