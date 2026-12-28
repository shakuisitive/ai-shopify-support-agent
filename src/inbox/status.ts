import { and, eq } from "drizzle-orm";
import type { ReasonCode } from "../agent/result";
import type { Db } from "../db/db";
import { tickets, type SystemActor, type TicketReasonCode, type TicketStatus } from "../db/schema";
import { appendAuditEntry } from "../ledger/audit-entries";
import { looksLikeTicketId } from "./ticket-id";

export { TICKET_REASON_CODES, type TicketReasonCode } from "../db/schema";

/** Why a Ticket is in `needs_operator`: a Run-level code or a Ticket-level one. */
export type StatusReasonCode = ReasonCode | TicketReasonCode;

/** Who is changing the status: an Operator, named by id, or a part of the system. */
export type StatusChangeActor =
  | { by: "operator"; operatorId: string }
  | { by: SystemActor };

/**
 * Where each status may go next. Any status may also go to `processing`, which is how a new
 * customer Message brings a Ticket back, `closed` included.
 */
const ALLOWED_NEXT: Record<TicketStatus, readonly TicketStatus[]> = {
  processing: ["awaiting_approval", "needs_operator", "executing", "answered", "closed"],
  awaiting_approval: ["executing", "needs_operator", "answered", "closed"],
  executing: ["answered", "needs_operator"],
  needs_operator: ["executing", "answered", "closed"],
  answered: ["closed", "needs_operator"],
  closed: ["needs_operator"],
};

export function isAllowedTransition(from: TicketStatus, to: TicketStatus): boolean {
  if (from === to) return false;
  return to === "processing" || ALLOWED_NEXT[from].includes(to);
}

export type TransitionResult =
  | { changed: true }
  | {
      changed: false;
      /**
       * `stale`: the Ticket isn't in `from` any more (or doesn't exist), so nothing was written.
       * `not_allowed`: the move isn't in the table. `reason_code_required`: `needs_operator` with no code.
       */
      why: "stale" | "not_allowed" | "reason_code_required";
    };

/**
 * Records a new Ticket opening in `processing` in the audit trail: an `ingestion` entry with no
 * from-status. Ingestion calls it on the transaction that inserts the Ticket.
 */
export async function recordTicketOpened(input: { db: Db; ticketId: string; now: Date }): Promise<void> {
  await appendAuditEntry({
    db: input.db,
    entry: {
      kind: "ticket_status",
      at: input.now,
      ticketId: input.ticketId,
      actor: "ingestion",
      fromState: null,
      toState: "processing",
    },
  });
}

/**
 * The only writer of a Ticket's status once the Ticket exists (ingestion sets the first one when it
 * inserts the Ticket and records it with {@link recordTicketOpened}). `from` is the status the
 * caller expects the Ticket to be in; the update only applies while it still is, so of two racing
 * changes the first wins and the second writes nothing. `needs_operator` must carry a Reason code,
 * and every other status clears it.
 *
 * Each change appends one `ticket_status` audit entry in the same transaction (a savepoint when the
 * handle is already a transaction), so the status and its entry commit or roll back together. A
 * refused or stale transition writes neither.
 */
export async function transitionTicketStatus(input: {
  db: Db;
  ticketId: string;
  from: TicketStatus;
  to: TicketStatus;
  reasonCode?: StatusReasonCode;
  actor: StatusChangeActor;
  now: Date;
  /** The trace of the job making the change, kept on its audit entry. */
  traceId?: string | null;
}): Promise<TransitionResult> {
  const { from, to } = input;
  if (!isAllowedTransition(from, to)) return { changed: false, why: "not_allowed" };
  const reasonCode = to === "needs_operator" ? (input.reasonCode ?? null) : null;
  if (to === "needs_operator" && !reasonCode) return { changed: false, why: "reason_code_required" };
  if (!looksLikeTicketId(input.ticketId)) return { changed: false, why: "stale" };

  const operatorId = input.actor.by === "operator" ? input.actor.operatorId : null;
  return input.db.transaction(async (tx) => {
    const updated = await tx
      .update(tickets)
      .set({
        status: to,
        statusReasonCode: reasonCode,
        statusChangedAt: input.now,
        statusChangedBy: input.actor.by,
        statusChangedByOperatorId: operatorId,
      })
      .where(and(eq(tickets.id, input.ticketId), eq(tickets.status, from)))
      .returning({ id: tickets.id });
    if (updated.length === 0) return { changed: false, why: "stale" } as const;

    await appendAuditEntry({
      db: tx,
      entry: {
        kind: "ticket_status",
        at: input.now,
        ticketId: input.ticketId,
        actor: input.actor.by,
        operatorId,
        fromState: from,
        toState: to,
        reasonCode,
        traceId: input.traceId ?? null,
      },
    });
    return { changed: true } as const;
  });
}

export type CloseTicketResult =
  | { changed: true }
  /**
   * `executing`: a reply or order change is going out, so Close waits. `changed_since_seen`: the
   * Ticket isn't in the status the Operator saw any more (a customer wrote, or another Operator
   * acted first), and the newer state stands.
   */
  | { changed: false; why: "executing" | "already_closed" | "changed_since_seen" | "unknown_ticket" };

/**
 * An Operator closes a Ticket. `from` is the status the Operator saw on the page, so the Close
 * only applies while the Ticket is still in it. Allowed from every status except `executing`.
 */
export async function closeTicket(input: {
  db: Db;
  ticketId: string;
  from: TicketStatus;
  operatorId: string;
  now: Date;
}): Promise<CloseTicketResult> {
  if (input.from === "executing") return { changed: false, why: "executing" };
  if (input.from === "closed") return { changed: false, why: "already_closed" };
  const result = await transitionTicketStatus({
    db: input.db,
    ticketId: input.ticketId,
    from: input.from,
    to: "closed",
    actor: { by: "operator", operatorId: input.operatorId },
    now: input.now,
  });
  if (result.changed) return result;
  return { changed: false, why: await whyUnchanged(input.db, input.ticketId) };
}

export type ReopenTicketResult =
  | { changed: true }
  | { changed: false; why: "not_closed" | "changed_since_seen" | "unknown_ticket" };

/**
 * An Operator reopens a Ticket they saw closed (`from`), which moves it to `needs_operator` with
 * the `reopened` code. Nothing changes if it has left `closed` since.
 */
export async function reopenTicket(input: {
  db: Db;
  ticketId: string;
  from: TicketStatus;
  operatorId: string;
  now: Date;
}): Promise<ReopenTicketResult> {
  if (input.from !== "closed") return { changed: false, why: "not_closed" };
  const result = await transitionTicketStatus({
    db: input.db,
    ticketId: input.ticketId,
    from: "closed",
    to: "needs_operator",
    reasonCode: "reopened",
    actor: { by: "operator", operatorId: input.operatorId },
    now: input.now,
  });
  if (result.changed) return result;
  return { changed: false, why: await whyUnchanged(input.db, input.ticketId) };
}

/** After a status write matched no row: the Ticket is gone, or it moved on from the status seen. */
async function whyUnchanged(db: Db, ticketId: string): Promise<"changed_since_seen" | "unknown_ticket"> {
  if (!looksLikeTicketId(ticketId)) return "unknown_ticket";
  const [row] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId));
  return row ? "changed_since_seen" : "unknown_ticket";
}
