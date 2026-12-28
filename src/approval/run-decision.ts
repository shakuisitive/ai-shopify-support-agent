import type { Db } from "../db/db";
import type { ActionState, WithdrawalReason } from "../db/schema";
import { auditTrailForTicket, type RejectReason } from "../ledger/audit-entries";
import type { StoredRun } from "../ledger/runs";

/** Where the Run's plan stands. `by` names the deciding Operator; `byOperatorId` tells the screen whether that was the viewer. */
export type RunDecision =
  /** Waiting for the Operator since its Actions were created. */
  | { kind: "pending"; since: Date }
  | { kind: "approved"; by: string; byOperatorId: string; at: Date }
  /** `reason` is null only for a rejection recorded without one. */
  | { kind: "rejected"; by: string; byOperatorId: string; at: Date; reason: RejectReason | null; note: string | null }
  /** Withdrawn before anyone decided; `because` is null when no reason was stored. */
  | { kind: "withdrawn"; because: WithdrawalReason | null }
  /** An Auto Run: the routing rules approved it. */
  | { kind: "auto" }
  /** The Run planned no Actions (Escalate, or a Run recorded with none). */
  | { kind: "none" };

/** What the decision reader needs of each of the Run's Actions. */
export type DecisionAction = { state: ActionState; stateChangedAt: Date; withdrawnBecause: WithdrawalReason | null };

/**
 * Where a Run's plan stands, read from its Actions and the Ticket's audit trail: the deciding
 * Operator is the one whose entry moved the Run's Actions out of `awaiting_approval`, named even
 * if since deactivated.
 */
export async function decisionOf(db: Db, run: Pick<StoredRun, "id" | "ticketId">, runActions: readonly DecisionAction[]): Promise<RunDecision> {
  if (runActions.length === 0) return { kind: "none" };
  const waiting = runActions.filter((a) => a.state === "awaiting_approval");
  if (waiting.length > 0) {
    return { kind: "pending", since: new Date(Math.min(...waiting.map((a) => a.stateChangedAt.getTime()))) };
  }
  const trail = await auditTrailForTicket({ db, ticketId: run.ticketId });
  const decided = trail.find(
    (entry) =>
      entry.kind === "action_state" &&
      entry.runId === run.id &&
      entry.actor === "operator" &&
      entry.fromState === "awaiting_approval" &&
      (entry.toState === "approved" || entry.toState === "rejected"),
  );
  if (decided?.operator) {
    const { name: by, id: byOperatorId } = decided.operator;
    if (decided.toState === "approved") return { kind: "approved", by, byOperatorId, at: decided.at };
    return { kind: "rejected", by, byOperatorId, at: decided.at, reason: decided.detail?.rejectReason ?? null, note: decided.note };
  }
  const created = trail.find((entry) => entry.kind === "action_state" && entry.runId === run.id && entry.fromState === null);
  if (created?.toState === "approved") return { kind: "auto" };
  return { kind: "withdrawn", because: runActions.find((a) => a.withdrawnBecause)?.withdrawnBecause ?? null };
}
