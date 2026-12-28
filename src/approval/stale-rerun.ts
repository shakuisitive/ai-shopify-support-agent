import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, runs, tickets } from "../db/schema";
import { looksLikeTicketId } from "../inbox/ticket-id";
import { isRetryableFailure, MAX_ATTEMPTS } from "./attempts";

/**
 * The Run whose plan went stale and is owed its one fresh Run, or null. The Ticket must be
 * `processing`, and its latest Run either had its plan go `stale` (some Action stale, none still
 * waiting or going out) and isn't itself a re-run (a stale re-run goes to the Operator instead), or is a re-run's attempt that couldn't reach
 * the store or whose agent threw, with attempts left: the next attempt then re-plans the same Run.
 */
export async function pendingStaleRerun(input: { db: Db; ticketId: string }): Promise<string | null> {
  const { db, ticketId } = input;
  if (!looksLikeTicketId(ticketId)) return null;
  const [ticket] = await db.select({ status: tickets.status }).from(tickets).where(eq(tickets.id, ticketId));
  if (ticket?.status !== "processing") return null;
  const [latest] = await db
    .select({ id: runs.id, rerunOfRunId: runs.rerunOfRunId, outcome: runs.outcome, retryable: runs.retryable, attempt: runs.attempt })
    .from(runs)
    .where(eq(runs.ticketId, ticketId))
    .orderBy(desc(runs.startedAt), desc(runs.id))
    .limit(1);
  if (!latest) return null;
  if (latest.rerunOfRunId !== null) {
    return isRetryableFailure(latest) && latest.attempt < MAX_ATTEMPTS ? latest.rerunOfRunId : null;
  }
  const states = await db.select({ state: actions.state }).from(actions).where(and(eq(actions.runId, latest.id), eq(actions.ticketId, ticketId)));
  const withdrawn = states.every((a) => a.state === "stale" || a.state === "superseded");
  return withdrawn && states.some((a) => a.state === "stale") ? latest.id : null;
}

/** Every Ticket owed a stale re-run (see `pendingStaleRerun`). */
export async function ticketsAwaitingStaleRerun(input: { db: Db }): Promise<string[]> {
  const processing = await input.db.select({ id: tickets.id }).from(tickets).where(eq(tickets.status, "processing"));
  const owed: string[] = [];
  for (const { id } of processing) {
    if ((await pendingStaleRerun({ db: input.db, ticketId: id })) !== null) owed.push(id);
  }
  return owed;
}
