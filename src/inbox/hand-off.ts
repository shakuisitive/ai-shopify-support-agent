import { and, asc, eq, inArray, isNull, min, ne } from "drizzle-orm";
import type { TicketInput } from "../agent/ticket-input";
import type { Db } from "../db/db";
import { messages, tickets } from "../db/schema";
import { looksLikeTicketId } from "./ticket-id";

/** Matches the partial index on unprocessed inbound Messages, so the query can use it. */
const unprocessedInbound = and(eq(messages.direction, "inbound"), isNull(messages.processedAt));

/**
 * The Tickets with at least one customer Message no Run has handled yet, the one whose oldest such
 * Message arrived first leading.
 */
export async function ticketsWithUnprocessedMessages(input: { db: Db }): Promise<string[]> {
  const rows = await input.db
    .select({ ticketId: messages.ticketId })
    .from(messages)
    .where(unprocessedInbound)
    .groupBy(messages.ticketId)
    .orderBy(asc(min(messages.internalDate)), asc(messages.ticketId));
  return rows.map((row) => row.ticketId);
}

/**
 * The ids of the Ticket's customer Messages no Run has handled yet, oldest first. A Run marks
 * exactly these as processed, so a Message that arrives after this read stays for the next Run.
 * Empty for an unknown id.
 */
export async function unprocessedInboundMessageIds(input: { db: Db; ticketId: string }): Promise<string[]> {
  if (!looksLikeTicketId(input.ticketId)) return [];
  const rows = await input.db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.ticketId, input.ticketId), unprocessedInbound))
    .orderBy(asc(messages.internalDate), asc(messages.id));
  return rows.map((row) => row.id);
}

/**
 * Marks customer Messages as handled by a Run. Outbound Messages and Messages already marked are
 * left alone, so marking again is a no-op. Returns how many Messages it changed.
 */
export async function markMessagesProcessed(input: {
  db: Db;
  messageIds: readonly string[];
  runId: string;
  now: Date;
}): Promise<number> {
  if (input.messageIds.length === 0) return 0;
  const rows = await input.db
    .update(messages)
    .set({ processedAt: input.now, processedByRunId: input.runId })
    .where(and(inArray(messages.id, [...input.messageIds]), unprocessedInbound))
    .returning({ id: messages.id });
  return rows.length;
}

/** Whether the Run marked any customer Message as handled. */
export async function runHandledMessages(input: { db: Db; runId: string }): Promise<boolean> {
  const [row] = await input.db.select({ id: messages.id }).from(messages).where(eq(messages.processedByRunId, input.runId)).limit(1);
  return row !== undefined;
}

/**
 * Agent core's input for a Ticket: the sender, every Message oldest first, and the sender's other
 * Tickets that aren't closed. The sender is matched exactly, so `alice+x@` and `alice@` are
 * different people. Agent core applies its own time window and history cap. Null for an unknown id.
 */
export async function loadTicketInput(input: { db: Db; ticketId: string }): Promise<TicketInput | null> {
  if (!looksLikeTicketId(input.ticketId)) return null;
  const [ticket] = await input.db
    .select({ id: tickets.id, customerEmail: tickets.customerEmail })
    .from(tickets)
    .where(eq(tickets.id, input.ticketId));
  if (!ticket) return null;

  const rows = await input.db
    .select({
      direction: messages.direction,
      newContent: messages.newContent,
      attachmentCount: messages.attachmentCount,
      bodyTruncated: messages.bodyTruncated,
    })
    .from(messages)
    .where(eq(messages.ticketId, ticket.id))
    .orderBy(asc(messages.internalDate), asc(messages.id));
  const otherOpenTickets = await input.db
    .select({ createdAt: tickets.createdAt })
    .from(tickets)
    .where(
      and(eq(tickets.customerEmail, ticket.customerEmail), ne(tickets.id, ticket.id), ne(tickets.status, "closed")),
    )
    .orderBy(asc(tickets.createdAt), asc(tickets.id));

  return {
    ticketId: ticket.id,
    senderEmail: ticket.customerEmail,
    messages: rows.map(({ attachmentCount, ...message }) => ({ ...message, hasAttachment: attachmentCount > 0 })),
    otherOpenTickets,
  };
}
