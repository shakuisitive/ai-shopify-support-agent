import { and, count, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { messages, tickets } from "../db/schema";
import { inTimeRange, type TimeRange } from "../db/time-range";

/**
 * Reads over a cohort: the Tickets created in a time range. A Ticket's creation time is its first
 * customer Message's `internalDate`, so a Ticket the customer writes to again stays in the cohort
 * of the day it first arrived.
 */

/** The ids of the Tickets created in the range. */
export async function ticketIdsCreatedIn(input: { db: Db; cohort: TimeRange }): Promise<string[]> {
  const rows = await input.db
    .select({ id: tickets.id })
    .from(tickets)
    .where(inTimeRange(tickets.createdAt, input.cohort));
  return rows.map((row) => row.id);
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
