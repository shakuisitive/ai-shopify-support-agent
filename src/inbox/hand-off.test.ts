import { describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../db/schema";
import { messages } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { TicketInput } from "../agent/ticket-input";
import {
  loadTicketInput,
  markMessagesProcessed,
  ticketsWithUnprocessedMessages,
  unprocessedInboundMessageIds,
} from "./hand-off";
import { ingestMessage } from "./ingest";
import { getTicketThread } from "./queries";
import { transitionTicketStatus } from "./status";
import { priceTable } from "../config/prices";
import { recordRun } from "../ledger/runs";
import { parsedMessage } from "./testing/parsed-message";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const inbox = { address: "support@demo-store.test" };
const start = new Date("2026-12-26T08:00:00Z");
const minutesLater = (n: number) => new Date(start.getTime() + n * 60_000);
const RUN_1 = "01900000-0000-7000-8000-000000000001";
const RUN_2 = "01900000-0000-7000-8000-000000000002";

/** Ingests one Gmail message into `thread` and returns its Ticket and Message ids. */
async function ingest(input: {
  id: string;
  thread: string;
  at: Date;
  from?: string;
  outbound?: boolean;
  text?: string;
  attachmentCount?: number;
}): Promise<{ ticketId: string; messageId: string }> {
  const result = await ingestMessage({
    db: db(),
    inbox,
    bodyMaxChars: 8000,
    onActivity: ignoreActivity,
    now: input.at,
    message: parsedMessage({
      gmailMessageId: input.id,
      gmailThreadId: input.thread,
      labels: input.outbound ? ["SENT"] : ["INBOX"],
      from: input.outbound
        ? { address: inbox.address, name: "Demo Store" }
        : { address: input.from ?? "carol@demo-store.test", name: null },
      internalDate: input.at,
      rfcMessageId: `<${input.id}@demo-store.test>`,
      subject: "Where is my order?",
      text: input.text ?? "Where is my order?",
      attachmentCount: input.attachmentCount ?? 0,
    }),
  });
  if (result.kind !== "ingested") throw new Error(`expected ${input.id} to be stored, got ${result.kind}`);
  return { ticketId: result.ticketId, messageId: result.messageId };
}

/** Records a Run on the Ticket with no model calls, so Messages can be marked as handled by it. */
async function recordRunOn(ticketId: string, runId: string) {
  await recordRun({
    db: db(),
    runId,
    ticketId,
    result: { outcome: "error", retryable: false },
    startedAt: start,
    finishedAt: start,
    attempt: 1,
    trace: null,
    prices: priceTable,
  });
}

/** Every Message's processed mark, oldest first. Nothing reads the Run id back yet, so it is read from the table. */
async function processedMarks() {
  return db()
    .select({ processedAt: messages.processedAt, processedByRunId: messages.processedByRunId })
    .from(messages)
    .orderBy(asc(messages.internalDate));
}

describe("ticketsWithUnprocessedMessages", () => {
  it("is answered from the partial index on unprocessed customer Messages", async () => {
    await ingest({ id: "msg-1", thread: "thread-a", at: start });
    const client = (db() as unknown as { $client: PGlite }).$client;
    const queries: { sql: string; params: unknown[] }[] = [];
    const logging = drizzle({ client, schema, logger: { logQuery: (sql, params) => queries.push({ sql, params }) } });
    await ticketsWithUnprocessedMessages({ db: logging });
    expect(queries).toHaveLength(1);

    // A handful of rows always favours a table scan, so the planner is told to avoid one.
    await client.exec("set enable_seqscan = off");
    try {
      const plan = await client.query(`explain ${queries[0]!.sql}`, queries[0]!.params);
      expect(JSON.stringify(plan.rows)).toContain("messages_unprocessed_inbound_idx");
    } finally {
      await client.exec("set enable_seqscan = on");
    }
  });

  it("is empty with no Tickets", async () => {
    expect(await ticketsWithUnprocessedMessages({ db: db() })).toEqual([]);
  });

  it("lists each Ticket with an unprocessed customer Message once, oldest waiting first", async () => {
    const later = await ingest({ id: "msg-1", thread: "thread-a", at: minutesLater(5) });
    await ingest({ id: "msg-2", thread: "thread-a", at: minutesLater(6) });
    const earlier = await ingest({ id: "msg-3", thread: "thread-b", at: minutesLater(1), from: "dan@demo-store.test" });

    expect(await ticketsWithUnprocessedMessages({ db: db() })).toEqual([earlier.ticketId, later.ticketId]);
  });

  it("never counts the store's own outbound Messages", async () => {
    const first = await ingest({ id: "msg-1", thread: "thread-a", at: start });
    await recordRunOn(first.ticketId, RUN_1);
    await markMessagesProcessed({ db: db(), messageIds: [first.messageId], runId: RUN_1, now: minutesLater(1) });
    await ingest({ id: "msg-2", thread: "thread-a", at: minutesLater(2), outbound: true });

    expect(await ticketsWithUnprocessedMessages({ db: db() })).toEqual([]);
  });
});

describe("markMessagesProcessed", () => {
  it("takes a Ticket off the unprocessed list once all its customer Messages are marked", async () => {
    const first = await ingest({ id: "msg-1", thread: "thread-a", at: start });
    const second = await ingest({ id: "msg-2", thread: "thread-a", at: minutesLater(1) });
    await recordRunOn(first.ticketId, RUN_1);

    expect(
      await markMessagesProcessed({ db: db(), messageIds: [first.messageId], runId: RUN_1, now: minutesLater(2) }),
    ).toBe(1);
    expect(await ticketsWithUnprocessedMessages({ db: db() })).toEqual([first.ticketId]);

    expect(
      await markMessagesProcessed({ db: db(), messageIds: [second.messageId], runId: RUN_1, now: minutesLater(3) }),
    ).toBe(1);
    expect(await ticketsWithUnprocessedMessages({ db: db() })).toEqual([]);
  });

  it("records when and by which Run each Message was handled", async () => {
    const { ticketId, messageId } = await ingest({ id: "msg-1", thread: "thread-a", at: start });
    await recordRunOn(ticketId, RUN_1);
    await markMessagesProcessed({ db: db(), messageIds: [messageId], runId: RUN_1, now: minutesLater(2) });

    expect(await processedMarks()).toEqual([{ processedAt: minutesLater(2), processedByRunId: RUN_1 }]);
  });

  it("changes nothing the second time, keeping the first Run's mark", async () => {
    const { ticketId, messageId } = await ingest({ id: "msg-1", thread: "thread-a", at: start });
    await recordRunOn(ticketId, RUN_1);
    await recordRunOn(ticketId, RUN_2);
    await markMessagesProcessed({ db: db(), messageIds: [messageId], runId: RUN_1, now: minutesLater(2) });

    expect(
      await markMessagesProcessed({ db: db(), messageIds: [messageId], runId: RUN_2, now: minutesLater(9) }),
    ).toBe(0);
    expect(await processedMarks()).toEqual([{ processedAt: minutesLater(2), processedByRunId: RUN_1 }]);
  });

  it("leaves outbound Messages unmarked and counts only the customer Messages it changed", async () => {
    const inbound = await ingest({ id: "msg-1", thread: "thread-a", at: start });
    const outbound = await ingest({ id: "msg-2", thread: "thread-a", at: minutesLater(1), outbound: true });
    await recordRunOn(inbound.ticketId, RUN_1);

    expect(
      await markMessagesProcessed({
        db: db(),
        messageIds: [inbound.messageId, outbound.messageId],
        runId: RUN_1,
        now: minutesLater(2),
      }),
    ).toBe(1);
    const thread = await getTicketThread({ db: db(), ticketId: inbound.ticketId });
    expect(thread?.messages.map((m) => [m.direction, m.processedAt])).toEqual([
      ["inbound", minutesLater(2)],
      ["outbound", null],
    ]);
  });

  it("refuses a Run id no Run was recorded under", async () => {
    const { messageId } = await ingest({ id: "msg-1", thread: "thread-a", at: start });
    await expect(
      markMessagesProcessed({ db: db(), messageIds: [messageId], runId: RUN_1, now: minutesLater(2) }),
    ).rejects.toThrow();
    expect(await processedMarks()).toEqual([{ processedAt: null, processedByRunId: null }]);
  });

  it("marks nothing for an empty list", async () => {
    await ingest({ id: "msg-1", thread: "thread-a", at: start });
    expect(await markMessagesProcessed({ db: db(), messageIds: [], runId: RUN_1, now: minutesLater(2) })).toBe(0);
    expect(await ticketsWithUnprocessedMessages({ db: db() })).toHaveLength(1);
  });
});

describe("unprocessedInboundMessageIds", () => {
  it("lists the Ticket's customer Messages no Run has handled, oldest first", async () => {
    const first = await ingest({ id: "msg-1", thread: "thread-a", at: start });
    const handled = await ingest({ id: "msg-2", thread: "thread-a", at: minutesLater(1) });
    await ingest({ id: "msg-3", thread: "thread-a", at: minutesLater(2), outbound: true });
    const latest = await ingest({ id: "msg-4", thread: "thread-a", at: minutesLater(3) });
    await ingest({ id: "msg-5", thread: "thread-b", at: minutesLater(4), from: "dan@demo-store.test" });
    await recordRunOn(first.ticketId, RUN_1);
    await markMessagesProcessed({ db: db(), messageIds: [handled.messageId], runId: RUN_1, now: minutesLater(5) });

    expect(await unprocessedInboundMessageIds({ db: db(), ticketId: first.ticketId })).toEqual([
      first.messageId,
      latest.messageId,
    ]);
  });

  it("is empty for an unknown or malformed Ticket id", async () => {
    expect(await unprocessedInboundMessageIds({ db: db(), ticketId: "01900000-0000-7000-8000-0000000000ff" })).toEqual([]);
    expect(await unprocessedInboundMessageIds({ db: db(), ticketId: "not-a-ticket" })).toEqual([]);
  });
});

describe("loadTicketInput", () => {
  it("is null for an unknown or malformed Ticket id", async () => {
    expect(await loadTicketInput({ db: db(), ticketId: "01900000-0000-7000-8000-0000000000ff" })).toBeNull();
    expect(await loadTicketInput({ db: db(), ticketId: "not-a-ticket" })).toBeNull();
  });

  it("gives Agent core the sender and every Message oldest first, in its own shape", async () => {
    const { ticketId } = await ingest({ id: "msg-1", thread: "thread-a", at: start, text: "Where is my order?" });
    await ingest({ id: "msg-3", thread: "thread-a", at: minutesLater(20), text: "Photo attached.", attachmentCount: 2 });
    // Stored after the follow-up but sent before it, so the order comes from the send time.
    await ingest({ id: "msg-2", thread: "thread-a", at: minutesLater(10), outbound: true, text: "Checking now." });

    const input: TicketInput | null = await loadTicketInput({ db: db(), ticketId });
    expect(input).toEqual({
      ticketId,
      senderEmail: "carol@demo-store.test",
      messages: [
        { direction: "inbound", newContent: "Where is my order?", hasAttachment: false, bodyTruncated: false },
        { direction: "outbound", newContent: "Checking now.", hasAttachment: false, bodyTruncated: false },
        { direction: "inbound", newContent: "Photo attached.", hasAttachment: true, bodyTruncated: false },
      ],
      otherOpenTickets: [],
    });
  });

  it("flags a Message whose new content was cut at the body cap", async () => {
    const { ticketId } = await ingest({ id: "msg-1", thread: "thread-a", at: start, text: "x".repeat(9000) });
    const input = await loadTicketInput({ db: db(), ticketId });
    expect(input?.messages.map((m) => [m.newContent.length, m.bodyTruncated])).toEqual([[8000, true]]);
  });

  it("keeps processed Messages and Messages of any age, leaving the window and the cap to Agent core", async () => {
    const old = await ingest({ id: "msg-1", thread: "thread-a", at: new Date("2026-01-01T08:00:00Z") });
    await recordRunOn(old.ticketId, RUN_1);
    await markMessagesProcessed({ db: db(), messageIds: [old.messageId], runId: RUN_1, now: start });
    await ingest({ id: "msg-2", thread: "thread-a", at: start });

    const input = await loadTicketInput({ db: db(), ticketId: old.ticketId });
    expect(input?.messages).toHaveLength(2);
  });

  it("lists the same sender's other Tickets that aren't closed, with when each opened", async () => {
    const { ticketId } = await ingest({ id: "msg-1", thread: "thread-a", at: minutesLater(30) });
    await ingest({ id: "msg-2", thread: "thread-b", at: minutesLater(10) });
    const closed = await ingest({ id: "msg-3", thread: "thread-c", at: minutesLater(5) });
    await moveFromProcessing(closed.ticketId, "closed");
    const answered = await ingest({ id: "msg-4", thread: "thread-d", at: minutesLater(1) });
    await moveFromProcessing(answered.ticketId, "answered");
    await ingest({ id: "msg-5", thread: "thread-e", at: minutesLater(2), from: "dan@demo-store.test" });

    const input = await loadTicketInput({ db: db(), ticketId });
    expect(input?.otherOpenTickets).toEqual([{ createdAt: minutesLater(1) }, { createdAt: minutesLater(10) }]);
  });

  it("treats a +tag address as a different sender", async () => {
    const { ticketId } = await ingest({ id: "msg-1", thread: "thread-a", at: start, from: "alice+x@demo-store.test" });
    await ingest({ id: "msg-2", thread: "thread-b", at: minutesLater(1), from: "alice@demo-store.test" });
    await ingest({ id: "msg-3", thread: "thread-c", at: minutesLater(2), from: "alice+x@demo-store.test" });

    const input = await loadTicketInput({ db: db(), ticketId });
    expect(input?.senderEmail).toBe("alice+x@demo-store.test");
    expect(input?.otherOpenTickets).toEqual([{ createdAt: minutesLater(2) }]);
  });
});

async function moveFromProcessing(ticketId: string, to: "answered" | "closed") {
  const moved = await transitionTicketStatus({
    db: db(),
    ticketId,
    from: "processing",
    to,
    actor: { by: "routing_rules" },
    now: minutesLater(40),
  });
  if (!moved.changed) throw new Error(`could not move the Ticket to ${to}`);
}
