import { reasonText } from "../inbox/reason-text";
import type { StatusReasonCode } from "../inbox/status";
import type { HandoffReason } from "./figures";

export interface WhyHandedOffRow extends HandoffReason {
  label: string;
}

/**
 * Where the report's words differ from the Ticket list's. An order change waits for approval
 * because the store chose so, so here it reads as policy, not as something that went wrong; the
 * Ticket list keeps "Changes an order or money".
 */
const REPORT_WORDS: Readonly<Partial<Record<StatusReasonCode, string>>> = {
  mutating_action: "Order change (needs approval by design)",
};

/** The block's words, shared by the page and the copied Markdown. */
export const WHY_HANDED_OFF_LABELS = {
  title: "Why handed off",
  none: "No Ticket was handed off to a person.",
  rowHeader: "Reason",
  countHeader: "Tickets",
} as const;

/** The ranked Reason codes in plain words, in the order given; a code with no words shows as itself. */
export function whyHandedOffRows(reasons: readonly HandoffReason[]): WhyHandedOffRow[] {
  return reasons.map((reason) => ({
    ...reason,
    label: (Object.hasOwn(REPORT_WORDS, reason.code) ? REPORT_WORDS[reason.code as StatusReasonCode] : reasonText(reason.code)) ?? reason.code,
  }));
}
