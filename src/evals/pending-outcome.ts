/**
 * The pending-outcome check: a reply that goes with a planned Action that changes the order is sent only
 * after that Action succeeded, so it must not describe the change as still to come or waiting for approval.
 * English patterns only; the test table beside this file lists the wording caught and the done wording
 * left alone.
 */
import type { ActionKind } from "../store/actions";

export type MutatingActionKind = Exclude<ActionKind, "send_reply">;

// "we will" / "we'll" / "I will" / "we are going to": something still to happen.
const WILL = String.raw`\b(?:we|i)(?:'ll|\s+will|\s+are\s+going\s+to|'re\s+going\s+to)\s+(?:(?:go\s+ahead\s+and|also|now|gladly|happily)\s+)?`;
const A_REFUND = String.raw`(?:a|your|the)\s+(?:full\s+|partial\s+)?refund`;

/** Wording that the change still waits for the team, whatever the kind. */
const WAITING: RegExp[] = [
  /\b(?:once|after|when|as\s+soon\s+as)\b[^.!?]{0,40}\bapprov/i,
  /\b(?:pending|awaiting|waiting\s+for|for)\s+(?:\w+\s+){0,2}?approval\b/i,
];

const PATTERNS: Record<MutatingActionKind, RegExp[]> = {
  cancel_order: [
    /\bwill\s+be\s+cancell?ed\b/i,
    new RegExp(String.raw`${WILL}cancel\b`, "i"),
    /\bnot\s+(?:been\s+)?cancell?ed\s+yet\b/i,
  ],
  refund_order: [
    /\bwill\s+be\s+refunded\b/i,
    new RegExp(String.raw`\brefund\s+will\s+be\s+(?:made|issued|processed|sent|arranged)\b`, "i"),
    new RegExp(String.raw`${WILL}(?:refund\b|(?:issue|process|send|arrange)\s+(?:you\s+)?${A_REFUND})`, "i"),
    /\bnot\s+(?:been\s+)?refunded\s+yet\b/i,
  ],
  update_shipping_address: [
    /\baddress\b[^.!?]{0,60}?\bwill\s+be\s+(?:updated|changed|corrected)\b/i,
    new RegExp(String.raw`${WILL}(?:update|change|correct)\s+(?:the|your)\s+(?:delivery\s+|shipping\s+)?address\b`, "i"),
  ],
};

/** Whether the reply describes any of the planned Actions as still to come rather than done. */
export function describesPlannedActionAsPending(reply: string, planned: readonly MutatingActionKind[]): boolean {
  if (planned.length === 0) return false;
  const text = reply.replace(/[‘’]/g, "'");
  return WAITING.some((p) => p.test(text)) || planned.some((kind) => PATTERNS[kind].some((p) => p.test(text)));
}
