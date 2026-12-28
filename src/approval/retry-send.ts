import { randomUUIDv7 } from "node:crypto";
import { eq, max } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, tickets } from "../db/schema";
import { transitionTicketStatus } from "../inbox/status";
import { looksLikeUuid } from "../inbox/ticket-id";
import { appendAuditEntry, auditTrailForTicket } from "../ledger/audit-entries";
import { latestRouteForTickets } from "../ledger/runs";
import { buildSendReply, serialisePayload } from "../store/actions";
import type { ApprovalJobs } from "./jobs";
import { replyText } from "./sent-reply";

export type RetrySendResult =
  | { ok: true; actionId: string }
  /** Someone retried this reply first: who and when, a deactivated Operator still named. */
  | { ok: false; why: "already_retried"; by: string; at: Date }
  /**
   * `not_retryable`: not a `failed` reply of the Ticket's latest Run whose change (if any)
   * succeeded, or no such Action. `changed_since_seen`: the Ticket no longer waits for the
   * Operator. `inbox_disconnected`: nothing could send it.
   */
  | { ok: false; why: "not_retryable" | "changed_since_seen" | "inbox_disconnected" };

type Refusal = Extract<RetrySendResult, { ok: false }>;

class Refused extends Error {
  constructor(readonly refusal: Refusal | "already_retried") {
    super("retry refused");
  }
}

/**
 * The Operator's Retry send on a reply that didn't go through: a new `send_reply` with a new id
 * and the text that was approved (the Operator's edit when there was one), created `approved` by
 * the Operator in the same Run, linked to the failed one by a `send_retried` audit entry, and the
 * Ticket moved `needs_operator` → `executing`, all in one transaction or not at all. `executeRun`
 * is sent after commit; a lost send (the web app sends none) is left to the sweep. The Run has
 * claimed Actions, so the order isn't re-checked, and its change, already done, isn't run again.
 *
 * Only a `failed` reply is retried: never an `unknown` one (it may have gone out) and never a reply
 * withdrawn behind a change that failed or is unclear. Each failed reply is retried at most once;
 * of two retries at once exactly one applies and the other is told who retried it and when.
 */
export async function retrySend(input: {
  db: Db;
  failedActionId: string;
  operatorId: string;
  /** Whether the store's Inbox can send now; a retry with nothing to send it is refused. */
  inboxConnected: boolean;
  now: Date;
  jobs: ApprovalJobs;
}): Promise<RetrySendResult> {
  const { db, failedActionId, operatorId, now } = input;
  if (!looksLikeUuid(failedActionId)) return { ok: false, why: "not_retryable" };
  const [failed] = await db.select().from(actions).where(eq(actions.id, failedActionId));
  if (!failed || failed.kind !== "send_reply") return { ok: false, why: "not_retryable" };
  const operator = { by: "operator", operatorId } as const;
  const newId = randomUUIDv7();

  try {
    await db.transaction(async (tx) => {
      // Locked as decisions, ingestion and processTicket lock it, so two retries take turns.
      const [ticket] = await tx.select({ status: tickets.status }).from(tickets).where(eq(tickets.id, failed.ticketId)).for("update");
      const [retried] = await tx.select({ id: actions.id }).from(actions).where(eq(actions.retryOfActionId, failed.id));
      if (retried) throw new Refused("already_retried");
      const runActions = await tx.select().from(actions).where(eq(actions.runId, failed.runId));
      const reply = runActions.find((a) => a.id === failed.id);
      const changesDone = runActions.filter((a) => a.kind !== "send_reply").every((a) => a.state === "succeeded");
      const latest = (await latestRouteForTickets({ db: tx, ticketIds: [failed.ticketId] })).get(failed.ticketId);
      if (reply?.state !== "failed" || !changesDone || latest?.runId !== failed.runId) throw new Refused({ ok: false, why: "not_retryable" });
      if (ticket?.status !== "needs_operator") throw new Refused({ ok: false, why: "changed_since_seen" });
      if (!input.inboxConnected) throw new Refused({ ok: false, why: "inbox_disconnected" });

      const [last] = await tx.select({ lastSeq: max(actions.seq) }).from(actions).where(eq(actions.runId, failed.runId));
      const payload = buildSendReply({ actionId: newId, ticketId: failed.ticketId, text: replyText(reply) });
      await tx.insert(actions).values({
        id: newId,
        runId: failed.runId,
        ticketId: failed.ticketId,
        kind: "send_reply",
        seq: (last?.lastSeq ?? 0) + 1,
        payload: serialisePayload(payload),
        retryOfActionId: failed.id,
        state: "approved",
        stateChangedAt: now,
      });
      // The new Action's creation entry: it names the reply it retries.
      await appendAuditEntry({
        db: tx,
        entry: {
          kind: "send_retried",
          at: now,
          ticketId: failed.ticketId,
          runId: failed.runId,
          actionId: newId,
          relatedActionId: failed.id,
          actor: "operator",
          operatorId,
          fromState: null,
          toState: "approved",
        },
      });
      const moved = await transitionTicketStatus({ db: tx, ticketId: failed.ticketId, from: "needs_operator", to: "executing", actor: operator, now });
      if (!moved.changed) throw new Refused({ ok: false, why: "changed_since_seen" });
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return error.refusal === "already_retried" ? await whoRetried(db, failed) : error.refusal;
  }

  // After commit. A lost send leaves the new reply approved, where the sweep finds it.
  await input.jobs.executeRun({ runId: failed.runId }).catch(() => {});
  return { ok: true, actionId: newId };
}

/** Who retried a reply and when, read from the `send_retried` entry naming it. */
async function whoRetried(db: Db, failed: { id: string; ticketId: string }): Promise<RetrySendResult> {
  const trail = await auditTrailForTicket({ db, ticketId: failed.ticketId });
  const entry = trail.find((e) => e.kind === "send_retried" && e.relatedActionId === failed.id);
  if (!entry?.operator) return { ok: false, why: "not_retryable" };
  return { ok: false, why: "already_retried", by: entry.operator.name, at: entry.at };
}
