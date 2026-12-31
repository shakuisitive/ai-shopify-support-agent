import { and, count, eq, sql } from "drizzle-orm";
import type { Db } from "../db/db";
import { messages, tickets, type TicketStatus } from "../db/schema";
import { inTimeRange, type TimeRange } from "../db/time-range";

/**
 * Reads over a cohort: the Tickets created in a time range. A Ticket's creation time is its first
 * customer Message's `internalDate`, so a Ticket the customer writes to again stays in the cohort
 * of the day it first arrived.
 */

/** A Ticket of the cohort and when it was created: its first customer Message's `internalDate`. */
export interface CohortTicket {
  id: string;
  createdAt: Date;
}

/** The Tickets created in the range, each with its creation time. */
export async function ticketsCreatedIn(input: { db: Db; cohort: TimeRange }): Promise<CohortTicket[]> {
  return input.db
    .select({ id: tickets.id, createdAt: tickets.createdAt })
    .from(tickets)
    .where(inTimeRange(tickets.createdAt, input.cohort));
}

/** How many customer Messages the cohort's Tickets hold, whenever each arrived. */
export async function inboundMessageCount(input: { db: Db; cohort: TimeRange }): Promise<number> {
  const [row] = await input.db
    .select({ n: count() })
    .from(messages)
    .innerJoin(tickets, eq(tickets.id, messages.ticketId))
    .where(and(eq(messages.direction, "inbound"), inTimeRange(tickets.createdAt, input.cohort)));
  return row?.n ?? 0;
}

/** When a cohort Ticket's customer first wrote, and when they first got a reply. */
export interface FirstReply {
  ticketId: string;
  status: TicketStatus;
  /** The earliest customer Message's Gmail `internalDate`. */
  firstInboundAt: Date;
  /**
   * The earliest outbound Message's Gmail `internalDate` at or after the first customer Message:
   * the agent's reply or the Operator's reply from Gmail, whichever came first. Null when none has.
   */
  firstReplyAt: Date | null;
}

/**
 * For each Ticket created in the range, its status and its first customer and first reply times,
 * both Gmail's `internalDate`, never the time the poller stored the Message. Both are read along
 * the Messages' (Ticket, internalDate) index.
 */
export async function firstReplyTimes(input: { db: Db; cohort: TimeRange }): Promise<FirstReply[]> {
  // Named with its table: a bare column in a selected field can be written unqualified, and inside
  // these subqueries "id" would then mean the Message's own id.
  const ticketId = sql`${tickets}.${sql.identifier(tickets.id.name)}`;
  const firstInbound = sql`(
    select min(i.internal_date) from ${messages} i
    where i.ticket_id = ${ticketId} and i.direction = 'inbound'
  )`;
  const rows = await input.db
    .select({
      ticketId: tickets.id,
      status: tickets.status,
      firstInboundAt: sql<Date>`${firstInbound}`.mapWith(tickets.createdAt),
      firstReplyAt: sql<Date | null>`(
        select min(o.internal_date) from ${messages} o
        where o.ticket_id = ${ticketId} and o.direction = 'outbound' and o.internal_date >= ${firstInbound}
      )`.mapWith(tickets.createdAt),
    })
    .from(tickets)
    .where(inTimeRange(tickets.createdAt, input.cohort));
  return rows;
}
