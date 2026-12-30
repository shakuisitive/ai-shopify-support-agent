import type { StatusReasonCode } from "./status";

/**
 * The one mapping from Reason codes to the plain words Operators see; the raw code shows only as a
 * tooltip. Typed against every Run-level and Ticket-level code, so a new code fails the typecheck
 * until it has words. The order matters too: the reports rank tied Reason codes in this order.
 */
export const REASON_TEXT: Record<StatusReasonCode, string> = {
  email_mismatch: "Sender's email doesn't match the order",
  mutating_multi_intent: "Asks for an order change and something else",
  legal_threat: "Customer mentions legal action",
  prompt_injection: "Email tries to give the agent orders",
  abuse: "Abusive message",
  low_confidence: "Agent wasn't sure what the customer wants",
  no_policy_match: "No Store policy section answers this",
  cross_country_address: "New address is in another country",
  unbacked_commitment: "Reply promises something the store can't back",
  ungrounded_reply: "Reply isn't backed by the order facts",
  classify_failed: "Agent couldn't read the email",
  draft_failed: "Agent couldn't write a reply",
  store_unavailable: "Store couldn't be reached",
  chargeback_threat: "Customer threatens a chargeback",
  upset_customer: "Customer is upset",
  other_intent: "Not a request the agent handles",
  repeated_contact: "Customer has written several times",
  cancel_blocked: "Store can't make this change right now",
  address_after_fulfillment: "Address change after the order shipped",
  ambiguous_order: "Not clear which order",
  delivered_status: "Carrier says it was delivered",
  delivery_exception: "Carrier reported a delivery problem",
  tracking_stale: "Tracking hasn't moved for days",
  mutating_action: "Changes an order or money",
  budget_exhausted: "Agent's spending limit reached",
  history_truncated: "Thread too long to read in full",
  has_attachment: "Has an attachment the agent can't open",
  body_truncated: "Email too long to read in full",
  policy_decline: "Reply says no, based on the Store policy",
  order_cancelled: "Order is already cancelled",
  unmatched_item: "Item isn't on the order",
  refund_needs_review: "Refund needs a closer look",
  no_shipping_address: "Order has no shipping address",
  agent_unavailable: "Agent couldn't run",
  not_a_customer: "Doesn't look like a customer",
  rejected: "You rejected the agent's plan",
  action_failed: "A change or reply didn't go through",
  order_changed: "The order changed while the agent was working on it",
  reopened: "You reopened this Ticket",
};

/** The plain words for a stored code, or null when the code has none. */
export function reasonText(code: string | null): string | null {
  if (code === null || !Object.hasOwn(REASON_TEXT, code)) return null;
  return REASON_TEXT[code as StatusReasonCode];
}
