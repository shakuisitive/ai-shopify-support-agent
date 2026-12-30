import { count, eq, min } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions } from "../db/schema";

/** Reads over every Action as it stands now, whatever Ticket it belongs to, for the live queue health. */

/** How many Actions have an outcome nobody knows yet: each one is a change that may or may not have happened. */
export async function unknownActionCount(input: { db: Db }): Promise<number> {
  const [row] = await input.db.select({ n: count() }).from(actions).where(eq(actions.state, "unknown"));
  return row?.n ?? 0;
}

/**
 * When the longest-waiting plan was made: the earliest creation time among Actions awaiting
 * approval, or null when none waits. An Action is only ever created in that state, never moved into
 * it, so the time it last changed state is when it was made.
 */
export async function oldestAwaitingApproval(input: { db: Db }): Promise<Date | null> {
  const [row] = await input.db
    .select({ since: min(actions.stateChangedAt) })
    .from(actions)
    .where(eq(actions.state, "awaiting_approval"));
  return row?.since ?? null;
}
