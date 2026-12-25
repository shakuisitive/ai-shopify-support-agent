import type { TicketReasonCode } from "../../src/inbox/status";

/**
 * Plain words for the Ticket-level Reason codes. Typed against every code, so a new one fails the
 * typecheck until it has words. Run-level codes join this mapping when Run data reaches the screens.
 */
export const TICKET_REASON_TEXT: Record<TicketReasonCode, string> = {
  rejected: "You rejected the agent's plan",
  action_failed: "A change or reply didn't go through",
  order_changed: "The order changed while the agent was working on it",
  reopened: "You reopened this Ticket",
};

export function ticketReasonText(code: string | null): string | null {
  if (code === null) return null;
  return Object.hasOwn(TICKET_REASON_TEXT, code) ? TICKET_REASON_TEXT[code as TicketReasonCode] : null;
}
