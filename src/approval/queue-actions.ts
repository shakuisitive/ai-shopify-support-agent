import { and, count, eq, isNull, min } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, auditEntries } from "../db/schema";

/** Reads over every Action as it stands now, whatever Ticket it belongs to, for the live queue health. */

/** How many Actions have an outcome nobody knows yet: each one is a change that may or may not have happened. */
export async function unknownActionCount(input: { db: Db }): Promise<number> {
  const [row] = await input.db.select({ n: count() }).from(actions).where(eq(actions.state, "unknown"));
  return row?.n ?? 0;
}

/**
 * When the longest-waiting plan was made: the earliest creation time among Actions awaiting
 * approval, or null when none waits. The creation time is the Action's creation entry in the audit
 * trail, which is never updated, so anything that touches the Action while it waits leaves the age
 * alone.
 */
export async function oldestAwaitingApproval(input: { db: Db }): Promise<Date | null> {
  const [row] = await input.db
    .select({ since: min(auditEntries.at) })
    .from(actions)
    .innerJoin(
      auditEntries,
      and(eq(auditEntries.actionId, actions.id), eq(auditEntries.kind, "action_state"), isNull(auditEntries.fromState)),
    )
    .where(eq(actions.state, "awaiting_approval"));
  return row?.since ?? null;
}
