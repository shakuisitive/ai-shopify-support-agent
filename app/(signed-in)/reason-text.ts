import type { TicketReasonCode } from "../../src/inbox/status";

/**
 * The one mapping from Reason codes to the plain words Operators see; the raw code shows only as a
 * tooltip. Typed against every code, so a new one fails the typecheck until it has words. Only the
 * Ticket-level codes are here so far; the Run-level codes join once Run data reaches the screens.
 */
export const REASON_TEXT: Record<TicketReasonCode, string> = {
  rejected: "You rejected the agent's plan",
  action_failed: "A change or reply didn't go through",
  order_changed: "The order changed while the agent was working on it",
  reopened: "You reopened this Ticket",
};

/** The plain words for a stored code, or null when the code has none yet. */
export function reasonText(code: string | null): string | null {
  if (code === null || !Object.hasOwn(REASON_TEXT, code)) return null;
  return REASON_TEXT[code as TicketReasonCode];
}
