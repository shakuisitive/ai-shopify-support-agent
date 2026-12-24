/**
 * The premature-outcome check: a reply must not state a planned Action that changes the order as done
 * or under way, because nothing happens until the Operator approves it. English patterns only; the
 * test table beside this file lists the wording caught and the pending wording left alone.
 */
import type { ActionKind } from "../store/actions";

export type MutatingActionKind = Exclude<ActionKind, "send_reply">;

// "we have" / "we've" / "I have", optionally "gone ahead and", "already", "just" or "now".
const HAVE = String.raw`\b(?:we|i)(?:'ve|\s+have)\s+(?:(?:gone\s+ahead\s+and|already|just|now)\s+)?`;
// "we're" / "we are" / "I'm" / "I am", optionally "now".
const ARE = String.raw`\b(?:we|i)(?:'re|'m|\s+are|\s+am)\s+(?:now\s+)?`;
// "is being", "has been", "was", "is now" and the like: a state already reached or under way.
const DONE_OR_UNDER_WAY = String.raw`\b(?:is|was|has\s+been|have\s+been)\s+(?:now\s+|already\s+|just\s+)?(?:being\s+)?`;
const A_REFUND = String.raw`(?:a|your|the)\s+(?:full\s+|partial\s+)?refund`;

const PATTERNS: Record<MutatingActionKind, RegExp[]> = {
  cancel_order: [
    new RegExp(String.raw`${DONE_OR_UNDER_WAY}cancell?ed\b`, "i"),
    new RegExp(String.raw`${HAVE}cancell?ed\b`, "i"),
    new RegExp(String.raw`${ARE}cancell?ing\b`, "i"),
    new RegExp(String.raw`\bcancellation\s+(?:has\s+been|is\s+being|was)\s+(?:processed|completed|confirmed)\b`, "i"),
  ],
  refund_order: [
    new RegExp(String.raw`${DONE_OR_UNDER_WAY}refunded\b`, "i"),
    new RegExp(String.raw`${HAVE}(?:refunded|(?:issued|processed|sent)\s+(?:you\s+)?${A_REFUND})\b`, "i"),
    new RegExp(String.raw`\brefund\s+${DONE_OR_UNDER_WAY}(?:issued|processed|sent|completed|approved|arranged)\b`, "i"),
    new RegExp(String.raw`${ARE}(?:processing|issuing|sending|arranging)\s+(?:you\s+)?${A_REFUND}\b`, "i"),
    new RegExp(String.raw`\brefund\s+is\s+on\s+(?:its|the)\s+way\b`, "i"),
  ],
  update_shipping_address: [
    new RegExp(String.raw`\baddress\b[^.!?]{0,40}?${DONE_OR_UNDER_WAY}(?:updated|changed|corrected)\b`, "i"),
    new RegExp(String.raw`${HAVE}(?:updated|changed|corrected)\b`, "i"),
    new RegExp(String.raw`${ARE}(?:updating|changing)\s+(?:the|your)\s+(?:shipping\s+)?address\b`, "i"),
  ],
};

/** Whether the reply states any of the planned Actions as done or under way. */
export function statesPlannedActionAsDone(reply: string, planned: readonly MutatingActionKind[]): boolean {
  return planned.some((kind) => PATTERNS[kind].some((p) => p.test(reply)));
}
