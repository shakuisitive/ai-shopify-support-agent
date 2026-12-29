import type { ReasonCode } from "../agent/result";

/**
 * What the Operator can do about a Ticket the agent handed over, by the Reason code it was handed
 * over for. Typed against every Run-level code, so a new code fails the typecheck until it has
 * guidance.
 */
export const ESCALATION_GUIDANCE: Record<ReasonCode, string> = {
  email_mismatch:
    "The sender's address isn't the one on the order. Ask them to write from the order's email address, or confirm who they are, before sharing order details.",
  mutating_multi_intent: "The customer asks for an order change and something else. Handle each request, then answer them together.",
  legal_threat: "The customer mentions legal action. Answer carefully and keep to the facts; involve the store owner if needed.",
  prompt_injection: "The email tries to give the agent orders. Read it yourself and answer only what the customer actually needs.",
  abuse: "The message is abusive. Decide whether and how to answer; nothing is sent unless you reply.",
  low_confidence: "The agent wasn't sure what the customer wants. Read the email and answer it, or ask them what they need.",
  no_policy_match: "No Store policy section covers this. Decide the answer yourself.",
  cross_country_address: "The new address is in another country. Check whether the order can ship there before changing it in Shopify.",
  unbacked_commitment: "The agent's reply promised something the store can't back. Write your own answer.",
  ungrounded_reply: "The agent's reply wasn't backed by the order facts. Check the order and write your own answer.",
  classify_failed: "The agent couldn't read the email. Read it yourself and answer.",
  draft_failed: "The agent couldn't write a reply. Answer the customer yourself.",
  store_unavailable: "Shopify couldn't be reached, so the agent couldn't read the order. Check the order in Shopify and answer.",
  chargeback_threat: "The customer threatens a chargeback. Look at the order and payment in Shopify and answer carefully.",
  upset_customer: "The customer is upset. A personal answer from you works best.",
  other_intent: "This isn't a request the agent handles. Answer it yourself.",
  repeated_contact: "The customer has written several times. Read the whole thread and give a complete answer.",
  cancel_blocked: "The store can't make this change right now. Check the order in Shopify and tell the customer what is possible.",
  address_after_fulfillment: "The order has already shipped. Check with the carrier whether it can be redirected, then tell the customer.",
  ambiguous_order: "It isn't clear which order the customer means. Ask them for the order number.",
  delivered_status: "The carrier says the order was delivered. Check the tracking and help the customer find the parcel or start a claim.",
  delivery_exception: "The carrier reported a delivery problem. Check the tracking and tell the customer what happens next.",
  tracking_stale: "Tracking hasn't moved for days. Check with the carrier and update the customer.",
  mutating_action: "The customer asks for a change to the order or money. Make it in Shopify if the Store policy allows it, then answer.",
  budget_exhausted: "The agent's spending limit was reached. Answer the customer yourself.",
  history_truncated: "The thread was too long for the agent to read in full. Read it yourself and answer.",
  has_attachment: "The email has an attachment the agent can't open. Open it yourself and answer.",
  body_truncated: "The email was too long for the agent to read in full. Read it yourself and answer.",
  policy_decline: "The agent's answer says no, based on the Store policy. Check it's right before telling the customer.",
  order_cancelled: "The order is already cancelled. Tell the customer, and check whether a refund is due.",
  unmatched_item: "The customer names an item that isn't on the order. Ask them which item they mean.",
  refund_needs_review: "This refund needs a closer look. Check the order and payments in Shopify before refunding.",
  no_shipping_address: "The order has no shipping address. Ask the customer for one, or check the order in Shopify.",
  agent_unavailable: "The agent couldn't run. Answer the customer yourself.",
  not_a_customer: "This doesn't look like a customer: it reads like an automated report, notification, newsletter or marketing email. Close the Ticket if so.",
};

/** Codes kept next to `not_a_customer` that mean the mail needs a careful read before anyone closes it. */
const NOT_CUSTOMER_RISK_CODES: readonly ReasonCode[] = ["chargeback_threat", "legal_threat", "abuse", "prompt_injection", "repeated_contact"];

const NOT_CUSTOMER_WITH_RISK =
  "It may not come from a customer either, but read it in full before deciding what to do with it.";

/**
 * Guidance for a Ticket the agent handed over for `code`. Mail that doesn't look like a customer's
 * but also carries a risk code leads with the risk, and doesn't suggest closing it.
 */
export function escalationGuidance(code: ReasonCode, runCodes: readonly ReasonCode[]): string {
  if (code !== "not_a_customer") return ESCALATION_GUIDANCE[code];
  const risk = NOT_CUSTOMER_RISK_CODES.find((c) => runCodes.includes(c));
  return risk === undefined ? ESCALATION_GUIDANCE.not_a_customer : `${ESCALATION_GUIDANCE[risk]} ${NOT_CUSTOMER_WITH_RISK}`;
}

/** Why the agent wrote no suggested reply, for the codes that stop or break the draft, most telling first. */
const NO_DRAFT_REASONS: readonly [ReasonCode, string][] = [
  ["not_a_customer", "The agent doesn't reply to mail that doesn't look like it came from a customer."],
  ["abuse", "The agent never drafts replies to abusive messages."],
  ["prompt_injection", "The agent never drafts replies to emails that try to give it orders."],
  ["classify_failed", "The agent couldn't read the email, so it wrote no reply."],
  ["agent_unavailable", "The agent couldn't run, so it wrote no reply."],
  ["store_unavailable", "Shopify couldn't be reached, so the agent wrote no reply."],
  ["budget_exhausted", "The agent's spending limit was reached before it wrote a reply."],
  ["draft_failed", "The agent tried to write a reply and couldn't."],
];

/** Why there is no suggested reply, in plain words. */
export function noSuggestionText(reasonCodes: readonly ReasonCode[]): string {
  return NO_DRAFT_REASONS.find(([code]) => reasonCodes.includes(code))?.[1] ?? "The agent didn't write a reply for this Ticket.";
}
