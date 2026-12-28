import type { Resolution } from "../ledger/resolution";

/** Each Resolution's name, as the answered strip shows it in bold. */
export const RESOLUTION_TEXT: Record<Resolution, string> = {
  auto_resolved: "Auto-resolved",
  approved: "Approved",
  edited: "Edited",
  operator_handled: "Operator-handled",
};

export interface ResolutionStrip {
  label: string;
  /** One line saying how the Ticket was handled. */
  how: string;
}

/**
 * The answered strip's Resolution and one line saying how, naming the Operator who approved the
 * plan or edited the reply when known. Null without a Resolution.
 */
export function resolutionStrip(
  resolution: Resolution | null,
  people: { approvedBy: string | null; editedBy: string | null },
): ResolutionStrip | null {
  if (resolution === null) return null;
  const label = RESOLUTION_TEXT[resolution];
  switch (resolution) {
    case "auto_resolved":
      return { label, how: "The agent handled it on its own: the routing rules let its plan run without anyone approving it." };
    case "approved":
      return { label, how: `${people.approvedBy ?? "An Operator"} approved the agent's plan, and the reply went out as the agent wrote it.` };
    case "edited":
      return { label, how: `${people.editedBy ?? people.approvedBy ?? "An Operator"} edited the agent's reply before it went out.` };
    case "operator_handled":
      return {
        label,
        how: "A person handled it: it came to Needs you, or an Operator rejected the plan, replied from Gmail, closed it, retried a send or said whether a change happened.",
      };
  }
}
