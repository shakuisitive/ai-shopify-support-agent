import type { ActionKind } from "../store/actions";

/**
 * Wording that promises or states a change to an order: a refund, a cancellation or a new delivery
 * address. One set of patterns, shared by the commitment guard on an Auto reply and by the eval checks
 * on every reply. English only.
 */

export const OUTCOMES = ["refund", "cancellation", "address"] as const;
export type Outcome = (typeof OUTCOMES)[number];

// "we will" / "we'll" / "I will": a promise of something still to happen. Not "will not".
export const WILL = String.raw`\b(?:we|i)(?:'ll|\s+will|\s+are\s+going\s+to|'re\s+going\s+to)\s+(?!not\b|never\b)(?:(?:go\s+ahead\s+and|also|now|gladly|happily)\s+)?`;
// "we have" / "we've": something already done.
const HAVE = String.raw`\b(?:we|i)(?:'ve|\s+have)\s+(?:(?:gone\s+ahead|already|just|\w+)\s+and\s+|(?:gone\s+ahead|already|just)\s+)?`;
export const A_REFUND = String.raw`(?:a|your|the)\s+(?:full\s+|partial\s+)?refund`;
const AN_ADDRESS = String.raw`(?:the|your)\s+(?:delivery\s+|shipping\s+)?address\b`;
const CHANGED = String.raw`(?:updated|changed|corrected)`;

/** "We will refund", "I'll issue a refund", "we'll cancel and refund". */
export const WE_WILL_REFUND = new RegExp(String.raw`${WILL}(?:cancel\s+and\s+)?(?:refund\b|reimburse\b|(?:issue|process|send|arrange)\s+(?:you\s+)?${A_REFUND})`, "i");
/** "We will cancel". */
export const WE_WILL_CANCEL = new RegExp(String.raw`${WILL}cancel\b`, "i");
/** "We'll update your address", "the address will be changed". */
export const ADDRESS_WILL_CHANGE: readonly RegExp[] = [
  new RegExp(String.raw`${WILL}(?:update|change|correct)\s+${AN_ADDRESS}`, "i"),
  new RegExp(String.raw`\baddress\b[^.!?]{0,60}?\bwill\s+be\s+${CHANGED}\b`, "i"),
];

/** Promises that the change will happen. */
export const PROMISED: Record<Outcome, readonly RegExp[]> = {
  refund: [
    WE_WILL_REFUND,
    new RegExp(String.raw`\byou(?:'ll|\s+will)\s+(?:be\s+refunded|(?:receive|get)\s+${A_REFUND}|get\s+your\s+money\s+back|(?:receive|get)\b(?:[^.!?]|(?<=\d)\.(?=\d)){0,25}\bback\b)`, "i"),
    new RegExp(String.raw`\b(?:refund|money)\s+will\s+be\s+(?:issued|processed|sent|returned)`, "i"),
  ],
  cancellation: [WE_WILL_CANCEL],
  address: ADDRESS_WILL_CHANGE,
};

/** Statements that the change has happened. */
export const DONE: Record<Outcome, readonly RegExp[]> = {
  refund: [
    new RegExp(String.raw`${HAVE}(?:refunded|reimbursed|(?:issued|processed|sent)\s+(?:you\s+)?${A_REFUND})`, "i"),
    new RegExp(String.raw`\b(?:refund|money)\s+(?:has\s+been|was|is\s+being)\s+(?:issued|processed|sent|returned|refunded)`, "i"),
    /\b(?:has|have|is\s+being)\s+(?:been\s+)?refunded\b/i,
    /\b(?:(?:has|have)\s+been|was|were)\s+cancell?ed\s+and\s+refunded\b/i,
  ],
  cancellation: [
    new RegExp(String.raw`${HAVE}cancel(?:l)?ed`, "i"),
    /\b(?:has\s+been|have\s+been|was|is\s+now|is\s+being)\s+cancel(?:l)?ed\b/i,
  ],
  address: [
    new RegExp(String.raw`${HAVE}${CHANGED}\s+${AN_ADDRESS}`, "i"),
    new RegExp(String.raw`\baddress\b[^.!?]{0,60}?\b(?:has\s+been|have\s+been|was|is\s+now)\s+${CHANGED}\b`, "i"),
  ],
};

/** Curly apostrophes made straight and runs of space made one, so the patterns see one spelling. */
export const normalise = (text: string): string => text.replace(/[‘’]/g, "'").replace(/\s+/g, " ");

export const anyMatch = (patterns: readonly RegExp[], text: string): boolean => patterns.some((p) => p.test(text));

/** The order facts that back an "already cancelled" or "already refunded" claim. */
export interface OrderFacts {
  cancelledAt?: string | null;
  refunds?: readonly unknown[];
}

/** A planned Action: its kind and payload as the Run planned it. */
export interface PlannedAction {
  kind: ActionKind;
  payload?: unknown;
}

/** The changes the planned Actions make. A cancel makes a refund too when its payload carries a refund method. */
export function plannedOutcomes(actions: readonly PlannedAction[]): Set<Outcome> {
  const found = new Set<Outcome>();
  for (const a of actions) {
    if (a.kind === "refund_order") found.add("refund");
    if (a.kind === "cancel_order") {
      found.add("cancellation");
      if (JSON.stringify(a.payload ?? null).includes("refundMethod")) found.add("refund");
    }
    if (a.kind === "update_shipping_address") found.add("address");
  }
  return found;
}

/** The changes the order already has, which a reply may state as done without a planned Action. */
function alreadyDone(order: OrderFacts | null): Set<Outcome> {
  const found = new Set<Outcome>();
  if (order?.cancelledAt != null) found.add("cancellation");
  if ((order?.refunds?.length ?? 0) > 0) found.add("refund");
  return found;
}

/**
 * The changes the reply states as done that no planned Action makes and the order does not already
 * have. Empty means every done-claim is backed.
 */
export function unbackedDoneClaims(reply: string, actions: readonly PlannedAction[], order: OrderFacts | null): Outcome[] {
  const text = normalise(reply);
  const planned = plannedOutcomes(actions);
  const already = alreadyDone(order);
  return OUTCOMES.filter((o) => !planned.has(o) && !already.has(o) && anyMatch(DONE[o], text));
}
