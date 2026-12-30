import type { ActionKind } from "../store/actions";
import { editedReplyText } from "./reply-edit";

/** What the decision bar is showing: the decision buttons, the reply editor open, or the reject row. */
export type BarMode = "idle" | "editing" | "rejecting";

export interface DecisionBarState {
  /** The approve button, in one fixed place in every mode; only its words and enabled state change. */
  approve: { label: string; decision: "approve" | "approve_edited"; disabled: boolean };
  /** The button beside it that opens and closes the reply editor; null when the Run has no reply. */
  toggle: "Edit reply" | "Cancel edit" | null;
}

/**
 * The decision bar's buttons for a Run's plan. Approve says "Approve all N", or "Approve reply" for
 * a reply-only Run; with the editor open it is "Approve with edits", disabled until the text could
 * replace the draft, so opening the editor never leaves an approve button ready under the cursor.
 */
export function decisionBar(input: {
  mode: BarMode;
  actionKinds: readonly ActionKind[];
  /** The reply as drafted, or null for a Run without a reply. */
  draft: string | null;
  /** The reply editor's text. */
  edited: string;
}): DecisionBarState {
  const { mode, actionKinds, draft, edited } = input;
  const editing = mode === "editing" && draft !== null;
  const replyOnly = actionKinds.length === 1 && actionKinds[0] === "send_reply";
  return {
    approve: editing
      ? { label: "Approve with edits", decision: "approve_edited", disabled: editedReplyText(edited, draft) === null }
      : { label: replyOnly ? "Approve reply" : `Approve all ${actionKinds.length}`, decision: "approve", disabled: false },
    toggle: draft === null ? null : editing ? "Cancel edit" : "Edit reply",
  };
}
