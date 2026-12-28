import { REJECT_REASONS, type RejectReason } from "../ledger/audit-entries";
import type { Decision } from "./decide-run";

/** The longest note an Operator may add to a rejection: one line for the audit trail. */
export const REJECT_NOTE_MAX_CHARS = 200;

/** Reads a form field only when it is text. */
function textField(form: FormData, name: string): string | null {
  const value = form.get(name);
  return typeof value === "string" ? value : null;
}

/**
 * The decision a decision bar form carries, with the Run the Operator saw, or null when the form
 * holds anything the bar couldn't have sent: no Run id, an unknown decision, a reject reason not on
 * the list or a note over the longest length. An edited reply is passed on as typed, since
 * decideRun checks it against the draft.
 */
export function readDecisionForm(form: FormData): { runId: string; decision: Decision } | null {
  const runId = textField(form, "runId");
  if (!runId) return null;
  switch (textField(form, "decision")) {
    case "approve":
      return { runId, decision: { kind: "approve" } };
    case "approve_edited": {
      const text = textField(form, "text");
      return text === null ? null : { runId, decision: { kind: "approve_edited", text } };
    }
    case "reject": {
      const reason = REJECT_REASONS.find((r): r is RejectReason => r === textField(form, "reason"));
      const note = textField(form, "note")?.trim() ?? "";
      if (!reason || note.length > REJECT_NOTE_MAX_CHARS) return null;
      return { runId, decision: note ? { kind: "reject", reason, note } : { kind: "reject", reason } };
    }
    default:
      return null;
  }
}
