import { asc, desc, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { messages, operators, tickets, type MessageDirection, type StatusActor, type TicketStatus } from "../db/schema";

export interface TicketRow {
  id: string;
  customerName: string | null;
  customerEmail: string;
  subject: string;
  status: TicketStatus;
  lastMessageAt: Date;
}

const ticketRowColumns = {
  id: tickets.id,
  customerName: tickets.customerName,
  customerEmail: tickets.customerEmail,
  subject: tickets.subject,
  status: tickets.status,
  lastMessageAt: tickets.lastMessageAt,
};

/** Every Ticket, whatever its status, latest Message first. */
export async function listTickets(input: { db: Db }): Promise<TicketRow[]> {
  return input.db
    .select(ticketRowColumns)
    .from(tickets)
    .orderBy(desc(tickets.lastMessageAt), desc(tickets.id));
}

export interface TicketThread {
  ticket: TicketRow & {
    createdAt: Date;
    waitingSince: Date | null;
    statusReasonCode: string | null;
    statusChangedAt: Date;
    statusChangedBy: StatusActor;
    statusChangedByOperatorId: string | null;
    /** The Operator who made the last status change, or null for a system change. */
    statusChangedByOperatorName: string | null;
  };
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

/** Whether a string can be a Ticket id, so a malformed id never reaches a uuid column. */
export const looksLikeTicketId = (id: string): boolean => UUID.test(id);

/** A Ticket and its Messages, or null for an unknown or malformed id. */
export async function getTicketThread(input: { db: Db; ticketId: string }): Promise<TicketThread | null> {
  if (!UUID.test(input.ticketId)) return null;
  const [ticket] = await input.db
    .select({
      ...ticketRowColumns,
      createdAt: tickets.createdAt,
      waitingSince: tickets.waitingSince,
      statusReasonCode: tickets.statusReasonCode,
      statusChangedAt: tickets.statusChangedAt,
      statusChangedBy: tickets.statusChangedBy,
      statusChangedByOperatorId: tickets.statusChangedByOperatorId,
      statusChangedByOperatorName: operators.name,
    })
    .from(tickets)
    .leftJoin(operators, eq(operators.id, tickets.statusChangedByOperatorId))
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
