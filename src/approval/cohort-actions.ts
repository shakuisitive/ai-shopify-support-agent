import { and, count, countDistinct, eq, sql } from "drizzle-orm";
import type { Db } from "../db/db";
import { ACTION_STATES, actions, auditEntries, tickets, type ActionState } from "../db/schema";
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

/** The cohort's Runs the Operator approved, and how many of them went out with the Operator's own reply. */
export interface ApprovedRunEdits {
  /** Runs with an Operator's `awaiting_approval` → `approved` move on any of their Actions. */
  approved: number;
  /** Of those, the Runs whose reply carries text the Operator edited, counted once however often it was retried. */
  edited: number;
}

/**
 * The Runs of the cohort's Tickets the Operator approved, and of those the ones approved with an
 * edited reply. Read from the audit trail's approvals, so a Run counts whatever happened to its
 * Actions after it was approved; a retried reply is created approved, not approved from waiting,
 * so it adds no Run.
 */
export async function approvedRunEdits(input: { db: Db; cohort: TimeRange }): Promise<ApprovedRunEdits> {
  const [row] = await input.db
    .select({
      approved: countDistinct(auditEntries.runId),
      edited: sql<number>`count(distinct ${actions.runId}) filter (where ${actions.kind} = 'send_reply' and ${actions.editedText} is not null)`.mapWith(Number),
    })
    .from(auditEntries)
    .innerJoin(tickets, eq(tickets.id, auditEntries.ticketId))
    .innerJoin(actions, eq(actions.runId, auditEntries.runId))
    .where(
      and(
        eq(auditEntries.kind, "action_state"),
        eq(auditEntries.actor, "operator"),
        eq(auditEntries.fromState, "awaiting_approval"),
        eq(auditEntries.toState, "approved"),
        inTimeRange(tickets.createdAt, input.cohort),
      ),
    );
  return { approved: row?.approved ?? 0, edited: row?.edited ?? 0 };
}
