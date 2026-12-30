import { count, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { ACTION_STATES, actions, tickets, type ActionState } from "../db/schema";
import { inTimeRange, type TimeRange } from "../db/time-range";

/**
 * Reads over a cohort's Actions: those of the Tickets created in a time range, whenever each was
 * made or ended. A retried reply is an Action of its own and counted as one.
 */

/** How many of the cohort's Actions are in each state now; every state present, zero when none is. */
export async function actionStateCounts(input: { db: Db; cohort: TimeRange }): Promise<Record<ActionState, number>> {
  const rows = await input.db
    .select({ state: actions.state, n: count() })
    .from(actions)
    .innerJoin(tickets, eq(tickets.id, actions.ticketId))
    .where(inTimeRange(tickets.createdAt, input.cohort))
    .groupBy(actions.state);
  const counts = Object.fromEntries(ACTION_STATES.map((state) => [state, 0])) as Record<ActionState, number>;
  for (const row of rows) counts[row.state] = row.n;
  return counts;
}
