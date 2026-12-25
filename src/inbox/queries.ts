import { asc, desc, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { messages, tickets, type MessageDirection, type TicketStatus } from "../db/schema";

export interface TicketRow {
  id: string;
  customerName: string | null;
  customerEmail: string;
  subject: string;
  status: TicketStatus;
  lastMessageAt: Date;
}

/** Every Ticket, whatever its status, latest Message first. */
export async function listTickets(input: { db: Db }): Promise<TicketRow[]> {
  return input.db
    .select({
      id: tickets.id,
      customerName: tickets.customerName,
      customerEmail: tickets.customerEmail,
      subject: tickets.subject,
      status: tickets.status,
      lastMessageAt: tickets.lastMessageAt,
    })
    .from(tickets)
    .orderBy(desc(tickets.lastMessageAt), desc(tickets.id));
}

export interface TicketThread {
  ticket: TicketRow & { createdAt: Date; waitingSince: Date | null };
  /** Oldest first. */
  messages: {
    id: string;
    direction: MessageDirection;
    fromAddress: string;
    fromName: string | null;
    internalDate: Date;
    newContent: string;
    processedAt: Date | null;
  }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A Ticket and its Messages, or null for an unknown or malformed id. */
export async function getTicketThread(input: { db: Db; ticketId: string }): Promise<TicketThread | null> {
  if (!UUID.test(input.ticketId)) return null;
  const [ticket] = await input.db
    .select({
      id: tickets.id,
      customerName: tickets.customerName,
      customerEmail: tickets.customerEmail,
      subject: tickets.subject,
      status: tickets.status,
      lastMessageAt: tickets.lastMessageAt,
      createdAt: tickets.createdAt,
      waitingSince: tickets.waitingSince,
    })
    .from(tickets)
    .where(eq(tickets.id, input.ticketId));
  if (!ticket) return null;
  const rows = await input.db
    .select({
      id: messages.id,
      direction: messages.direction,
      fromAddress: messages.fromAddress,
      fromName: messages.fromName,
      internalDate: messages.internalDate,
      newContent: messages.newContent,
      processedAt: messages.processedAt,
    })
    .from(messages)
    .where(eq(messages.ticketId, ticket.id))
    .orderBy(asc(messages.internalDate), asc(messages.id));
  return { ticket, messages: rows };
}

/** The latest Message's threading headers, for a reply in the same thread. */
export async function latestThreadingHeaders(input: { db: Db; ticketId: string }): Promise<{
  gmailThreadId: string;
  rfcMessageId: string | null;
  references: string | null;
} | null> {
  if (!UUID.test(input.ticketId)) return null;
  const [row] = await input.db
    .select({
      gmailThreadId: tickets.gmailThreadId,
      rfcMessageId: messages.rfcMessageId,
      references: messages.references,
    })
    .from(tickets)
    .innerJoin(messages, eq(messages.ticketId, tickets.id))
    .where(eq(tickets.id, input.ticketId))
    .orderBy(desc(messages.internalDate), desc(messages.id))
    .limit(1);
  return row ?? null;
}
