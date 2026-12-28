import { and, asc, eq, gte, inArray, notExists, or } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, auditEntries } from "../db/schema";
import { looksLikeUuid } from "../inbox/ticket-id";
import type { NeedsYouAction } from "./needs-you";

/** The columns an Action is read with for the Needs-you detail and the held-plan box. */
export const NEEDS_YOU_ACTION_COLUMNS = {
  id: actions.id,
  kind: actions.kind,
  state: actions.state,
  failureText: actions.failureText,
  failureReasonCode: actions.failureReasonCode,
  reconcileResult: actions.reconcileResult,
  withdrawnBecause: actions.withdrawnBecause,
  changedFields: actions.changedFields,
  retryOfActionId: actions.retryOfActionId,
  payload: actions.payload,
  deferredSince: actions.deferredSince,
};

/** The columns an Action is read with for the Ticket's history, by Run. */
export const HISTORY_ACTION_COLUMNS = {
  id: actions.id,
  runId: actions.runId,
  kind: actions.kind,
  state: actions.state,
  withdrawnBecause: actions.withdrawnBecause,
  changedFields: actions.changedFields,
  retryOfActionId: actions.retryOfActionId,
  reconcileResult: actions.reconcileResult,
};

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

/** An Action on the Ticket whose outcome nobody has dealt with yet, with what the card shows of it. */
export interface UnsettledAction extends NeedsYouAction {
  state: "unknown" | "failed";
  stateChangedAt: Date;
}

/**
 * The Ticket's Actions whose outcome nobody has dealt with, oldest first: each one `unknown`, or
 * `failed` with no Operator decision on the Ticket since it failed. Every such decision leaves an
 * Operator audit entry: saying it didn't happen, retrying the send, deciding a later Run, closing
 * the Ticket. While one exists, no new Run may go Auto, so the failure can't be buried under a plan
 * that runs without an Operator seeing it.
 */
export async function unsettledActions(input: { db: Db; ticketId: string; limit?: number }): Promise<UnsettledAction[]> {
  if (!looksLikeUuid(input.ticketId)) return [];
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
  const query = input.db
    .select({
      ...NEEDS_YOU_ACTION_COLUMNS,
      stateChangedAt: actions.stateChangedAt,
    })
    .from(actions)
    .where(
      and(
        eq(actions.ticketId, input.ticketId),
        or(eq(actions.state, "unknown"), and(eq(actions.state, "failed"), notExists(decidedSince))),
      ),
    )
    .orderBy(asc(actions.stateChangedAt), asc(actions.id))
    .$dynamic();
  const rows = await (input.limit === undefined ? query : query.limit(input.limit));
  // The where clause lets only these two states through.
  return rows.map((row) => ({ ...row, state: row.state as UnsettledAction["state"] }));
}

/** Whether the Ticket has an Action whose outcome nobody has dealt with (see `unsettledActions`). */
export async function hasUnsettledAction(input: { db: Db; ticketId: string }): Promise<boolean> {
  return (await unsettledActions({ ...input, limit: 1 })).length > 0;
}
