import { and, eq, gte, inArray, notExists, or } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, auditEntries } from "../db/schema";
import { looksLikeUuid } from "../inbox/ticket-id";

/**
 * Whether an earlier Run's change or reply on the Ticket is still going out (`approved` or
 * `executing`), so a new Run should wait and read the thread after it.
 */
export async function hasActionGoingOut(input: { db: Db; ticketId: string }): Promise<boolean> {
  if (!looksLikeUuid(input.ticketId)) return false;
  const [row] = await input.db
    .select({ id: actions.id })
    .from(actions)
    .where(and(eq(actions.ticketId, input.ticketId), inArray(actions.state, ["approved", "executing"])))
    .limit(1);
  return row !== undefined;
}

/**
 * Whether the Ticket has an Action whose outcome nobody has dealt with: one `unknown`, or one
 * `failed` with no Operator decision on the Ticket since it failed. Every such decision leaves an
 * Operator audit entry: saying it didn't happen, retrying the send, deciding a later Run, closing
 * the Ticket. While one exists, no new Run may go Auto, so the
 * failure can't be buried under a plan that runs without an Operator seeing it.
 */
export async function hasUnsettledAction(input: { db: Db; ticketId: string }): Promise<boolean> {
  if (!looksLikeUuid(input.ticketId)) return false;
  const decidedSince = input.db
    .select({ id: auditEntries.id })
    .from(auditEntries)
    .where(
      and(
        eq(auditEntries.ticketId, actions.ticketId),
        eq(auditEntries.actor, "operator"),
        gte(auditEntries.at, actions.stateChangedAt),
      ),
    );
  const [row] = await input.db
    .select({ id: actions.id })
    .from(actions)
    .where(
      and(
        eq(actions.ticketId, input.ticketId),
        or(eq(actions.state, "unknown"), and(eq(actions.state, "failed"), notExists(decidedSince))),
      ),
    )
    .limit(1);
  return row !== undefined;
}
