import type { ActionState, WithdrawalReason } from "../db/schema";

/**
 * The one mapping from Action states to the words Operators see. Typed against every state, so a
 * new state fails the typecheck until it has words.
 */
export const ACTION_STATE_TEXT: Record<ActionState, string> = {
  awaiting_approval: "Waiting for your approval",
  approved: "Approved, queued",
  executing: "Running",
  succeeded: "Done",
  failed: "Didn't go through",
  unknown: "Not sure it happened",
  rejected: "Rejected",
  superseded: "Withdrawn",
  stale: "Withdrawn, out of date",
};

/**
 * The one mapping from the reasons an Action was withdrawn to the words Operators see. Typed
 * against every reason, so a new reason fails the typecheck until it has words.
 */
export const WITHDRAWAL_REASON_TEXT: Record<WithdrawalReason, string> = {
  new_message: "The customer wrote again",
  operator_reply: "Someone replied from Gmail",
  order_changed: "The order changed",
  refund_window_closed: "The refund window closed",
  ticket_left_processing: "The Ticket was handled while the agent was working",
};
