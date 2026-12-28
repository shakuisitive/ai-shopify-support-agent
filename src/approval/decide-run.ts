import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, tickets } from "../db/schema";
import { transitionTicketStatus } from "../inbox/status";
import { looksLikeUuid } from "../inbox/ticket-id";
import { appendAuditEntry, type RejectReason } from "../ledger/audit-entries";
import { getRun } from "../ledger/runs";
import { moveAction, type Action, type ActionMoveAudit } from "./actions";
import type { ApprovalJobs } from "./jobs";
import { payloadVariables } from "./plan-steps";
import { decisionOf } from "./run-decision";

/** The longest reply an Operator may approve in place of the draft. */
export const EDITED_REPLY_MAX_CHARS = 10_000;

/** One decision for a whole Run. */
export type Decision =
  | { kind: "approve" }
  /** Approve, sending `text` instead of the draft reply. */
  | { kind: "approve_edited"; text: string }
  | { kind: "reject"; reason: RejectReason; note?: string };

export type DecideRunResult =
  | { ok: true }
  /** Another decision came first: who made it and when, a deactivated Operator still named. */
  | { ok: false; why: "already_decided"; decision: "approved" | "rejected"; by: string; at: Date }
  | {
      ok: false;
      /**
       * `withdrawn`: the plan was withdrawn before anyone decided. `changed_since_seen`: the plan
       * still waits but the Ticket has moved on (the customer wrote again). `invalid_edit`: the
       * edited reply is blank, the same as the draft, or too long. `nothing_to_decide`: no such
       * Run, or a Run that never waited for the Operator (Escalate, or Auto approved by the rules).
       */
      why: "withdrawn" | "changed_since_seen" | "invalid_edit" | "nothing_to_decide";
    };

type Refusal = Extract<DecideRunResult, { ok: false }>;

/**
 * Thrown inside the transaction to roll it back. Carries what to tell the Operator, or
 * `no_longer_waiting` when the plan had already left `awaiting_approval` (another decision came
 * first, or it was withdrawn), which is read from the committed state afterwards.
 */
class Refused extends Error {
  constructor(readonly refusal: Refusal | "no_longer_waiting") {
    super("decision refused");
  }
}

/** Where a decision moves the Actions and the Ticket, and what each Action's audit entry adds. */
function movesFor(decision: Decision): { actionTo: "approved" | "rejected"; ticketTo: "executing" | "needs_operator"; audit?: ActionMoveAudit } {
  if (decision.kind !== "reject") return { actionTo: "approved", ticketTo: "executing" };
  return {
    actionTo: "rejected",
    ticketTo: "needs_operator",
    audit: { note: decision.note?.trim() || null, detail: { rejectReason: decision.reason } },
  };
}

/** The edited reply to store, trimmed, or null when it may not be sent in place of the draft. */
function editedReply(text: string, runActions: readonly Action[]): string | null {
  const reply = runActions.find((a) => a.kind === "send_reply");
  if (!reply) return null;
  const edited = text.trim();
  const draft = payloadVariables<{ text: string }>(reply.payload).text.trim();
  if (edited === "" || edited === draft || edited.length > EDITED_REPLY_MAX_CHARS) return null;
  return edited;
}

/**
 * An Operator's one decision on a Run's plan, applied in one transaction or not at all.
 *
 * Approve moves every `awaiting_approval` Action to `approved` and the Ticket from
 * `awaiting_approval` to `executing`, then sends `executeRun` after commit (a lost send is left to
 * the sweep). Approve edited does the same and stores the Operator's reply beside the draft, which
 * stays in the payload, with a `reply_edited` audit entry. Reject moves the Actions to `rejected`,
 * with the reason and note on their audit entries, and the Ticket to `needs_operator` with
 * `rejected`; nothing is sent and no new Run starts.
 *
 * An Auto Run held for approval is decided the same way. When the plan no longer waits, or the
 * Ticket has moved on, nothing changes and the result says why; of two racing decisions exactly
 * one applies.
 */
export async function decideRun(input: {
  db: Db;
  runId: string;
  operatorId: string;
  decision: Decision;
  now: Date;
  jobs: ApprovalJobs;
}): Promise<DecideRunResult> {
  const { db, runId, operatorId, decision, now } = input;
  if (!looksLikeUuid(runId)) return { ok: false, why: "nothing_to_decide" };
  const run = await getRun({ db, runId });
  if (!run) return { ok: false, why: "nothing_to_decide" };
  const operator = { by: "operator", operatorId } as const;
  const { actionTo, ticketTo, audit } = movesFor(decision);

  try {
    await db.transaction(async (tx) => {
      // Locked as ingestion and processTicket lock it, so a new Message and this decision take turns.
      const [ticket] = await tx.select({ status: tickets.status }).from(tickets).where(eq(tickets.id, run.ticketId)).for("update");
      const runActions = await tx.select().from(actions).where(eq(actions.runId, runId)).orderBy(asc(actions.seq));
      const waiting = runActions.filter((a) => a.state === "awaiting_approval");
      if (waiting.length === 0) throw new Refused("no_longer_waiting");
      if (ticket?.status !== "awaiting_approval") throw new Refused({ ok: false, why: "changed_since_seen" });

      const edited = decision.kind === "approve_edited" ? editedReply(decision.text, runActions) : null;
      if (decision.kind === "approve_edited" && edited === null) throw new Refused({ ok: false, why: "invalid_edit" });

      for (const action of waiting) {
        const editsThis = edited !== null && action.kind === "send_reply";
        const moved = await moveAction({
          db: tx,
          actionId: action.id,
          from: "awaiting_approval",
          to: actionTo,
          actor: operator,
          now,
          changes: editsThis ? { edit: { text: edited, byOperatorId: operatorId, at: now } } : undefined,
          audit,
        });
        // Another decision moved it first: undo ours and report theirs.
        if (!moved.moved) throw new Refused("no_longer_waiting");
        if (editsThis) {
          await appendAuditEntry({
            db: tx,
            entry: {
              kind: "reply_edited",
              at: now,
              ticketId: run.ticketId,
              runId,
              actionId: action.id,
              actor: "operator",
              operatorId,
              fromState: "approved",
              toState: "approved",
            },
          });
        }
      }

      const moved = await transitionTicketStatus({
        db: tx,
        ticketId: run.ticketId,
        from: "awaiting_approval",
        to: ticketTo,
        reasonCode: ticketTo === "needs_operator" ? "rejected" : undefined,
        actor: operator,
        now,
      });
      if (!moved.changed) throw new Refused({ ok: false, why: "changed_since_seen" });
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return error.refusal === "no_longer_waiting" ? await whyNotWaiting(db, run) : error.refusal;
  }

  if (ticketTo === "executing") {
    // After commit. A lost send leaves the Run's Actions approved, where the sweep finds them.
    await input.jobs.executeRun({ runId }).catch(() => {});
  }
  return { ok: true };
}

/** Why a Run's plan no longer waits, read from what is now committed. */
async function whyNotWaiting(db: Db, run: { id: string; ticketId: string }): Promise<Refusal> {
  const runActions = await db.select().from(actions).where(eq(actions.runId, run.id));
  const decision = await decisionOf(db, run, runActions);
  switch (decision.kind) {
    case "approved":
    case "rejected":
      return { ok: false, why: "already_decided", decision: decision.kind, by: decision.by, at: decision.at };
    case "withdrawn":
      return { ok: false, why: "withdrawn" };
    // Still pending means the Actions were moved back under us, which no rule allows; treat as moved on.
    case "pending":
      return { ok: false, why: "changed_since_seen" };
    case "auto":
    case "none":
      return { ok: false, why: "nothing_to_decide" };
  }
}
