import type { ActionState, WithdrawalReason } from "../db/schema";
import type { RejectReason } from "../ledger/audit-entries";
import type { ActionKind } from "../store/actions";
import type { Settlement } from "./needs-you";
import { readReconcileResult } from "./reconcile";
import { ACTION_KIND_TEXT, REJECT_REASON_TEXT, WITHDRAWAL_REASON_TEXT, changedFieldText } from "./words";

/** An Action as the Ticket's history reads it. */
export interface HistoryAction {
  id: string;
  kind: ActionKind;
  state: ActionState;
  withdrawnBecause: WithdrawalReason | null;
  changedFields: string[] | null;
  retryOfActionId: string | null;
  reconcileResult: unknown;
}

/** Who rejected an Action, picked from the audit trail. */
export interface Rejection {
  by: string;
  reason: RejectReason | null;
  note: string | null;
}

/** What the audit trail says Operators did to the Ticket's Actions, by Action id. */
export interface HistoryContext {
  settlements: ReadonlyMap<string, Settlement>;
  /** By the new reply's Action id, as `ticketRunView` returns them. */
  retries: ReadonlyMap<string, { by: string }>;
  rejections: ReadonlyMap<string, Rejection>;
}

export type FateTone = "done" | "withdrawn" | "rejected" | "failed" | "open";

/** What became of one Action, in plain words: a headline and, when there is one, why. */
export interface ActionFate {
  actionId: string;
  text: string;
  why: string | null;
  tone: FateTone;
}

const NO_REASON = "No reason was recorded";

/**
 * What became of each of a Run's Actions, in the order given: done, withdrawn and why, rejected and
 * by whom, didn't go through, settled by an Operator, retried. Withdrawals always carry a reason,
 * with a plain fallback for rows stored before the reason was.
 */
export function actionFates(runActions: readonly HistoryAction[], ctx: HistoryContext): ActionFate[] {
  // Retries are keyed by the new reply; the failed one it retries is the one that says "retried".
  const retriedBy = new Map<string, string>();
  for (const a of runActions) {
    const retry = a.retryOfActionId ? ctx.retries.get(a.id) : undefined;
    if (a.retryOfActionId && retry) retriedBy.set(a.retryOfActionId, retry.by);
  }
  return runActions.map((a) => {
    const fate = fateOf(a, ctx, retriedBy.get(a.id));
    const kind = a.retryOfActionId ? `${ACTION_KIND_TEXT[a.kind]}, sent again` : ACTION_KIND_TEXT[a.kind];
    return { actionId: a.id, text: `${kind}: ${fate.text}`, why: fate.why, tone: fate.tone };
  });
}

function fateOf(a: HistoryAction, ctx: HistoryContext, retriedBy: string | undefined): Omit<ActionFate, "actionId"> {
  const settled = ctx.settlements.get(a.id);
  const reply = a.kind === "send_reply";
  switch (a.state) {
    case "succeeded": {
      if (settled) return { text: `done, settled by ${settled.by}`, why: null, tone: "done" };
      const confirmed = readReconcileResult(a.reconcileResult)?.outcome === "confirmed";
      return { text: "done", why: confirmed ? "A later check confirmed it" : null, tone: "done" };
    }
    case "failed": {
      const parts = [settled ? `didn't happen, settled by ${settled.by}` : "didn't go through"];
      if (retriedBy) parts.push(`retried by ${retriedBy}`);
      return { text: parts.join(", "), why: null, tone: "failed" };
    }
    case "unknown":
      return { text: reply ? "not sure it was sent" : "not sure it happened", why: null, tone: "failed" };
    case "rejected": {
      const rejection = ctx.rejections.get(a.id);
      if (!rejection) return { text: "rejected", why: null, tone: "rejected" };
      const why = [rejection.reason ? REJECT_REASON_TEXT[rejection.reason] : null, rejection.note].filter((s) => s).join(": ");
      return { text: `rejected by ${rejection.by}`, why: why || null, tone: "rejected" };
    }
    case "superseded":
    case "stale":
      return {
        text: a.state === "stale" ? "withdrawn, out of date" : "withdrawn",
        why: withdrawalWhy(a),
        tone: "withdrawn",
      };
    case "awaiting_approval":
      return { text: "waiting for approval", why: null, tone: "open" };
    case "approved":
      return { text: "approved, queued", why: null, tone: "open" };
    case "executing":
      return { text: "running", why: null, tone: "open" };
  }
}

/** Why an Action was withdrawn: what changed on the order when that is stored, else the reason, else a plain fallback. */
function withdrawalWhy(a: HistoryAction): string {
  const fields = a.changedFields ?? [];
  if (fields.length > 0 && (a.withdrawnBecause === "order_changed" || a.withdrawnBecause === null)) {
    return fields.map(changedFieldText).join(". ");
  }
  return a.withdrawnBecause ? WITHDRAWAL_REASON_TEXT[a.withdrawnBecause] : NO_REASON;
}
