import type { ActionState, WithdrawalReason } from "../db/schema";
import type { RejectReason } from "../ledger/audit-entries";
import type { ActionKind } from "../store/actions";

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
  change_did_not_succeed: "The change before it didn't go through, or may not have",
};

/**
 * The one mapping from Action kinds to the words Operators see. Typed against every kind, so a new
 * kind fails the typecheck until it has words.
 */
export const ACTION_KIND_TEXT: Record<ActionKind, string> = {
  send_reply: "Reply to the customer",
  cancel_order: "Cancellation",
  refund_order: "Refund",
  update_shipping_address: "Address change",
};

/**
 * The one mapping from the reasons an Operator rejects a plan for to the words Operators see, as
 * on the reject row's pills. Typed against every reason, so a new reason fails the typecheck until
 * it has words.
 */
export const REJECT_REASON_TEXT: Record<RejectReason, string> = {
  wrong_amount_or_items: "Wrong amount or items",
  policy_disallows: "The Store policy doesn't allow this",
  will_reply_myself: "I'll reply to the customer myself",
  other: "Other",
};
