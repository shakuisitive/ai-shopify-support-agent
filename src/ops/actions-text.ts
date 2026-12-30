import { ACTION_STATE_TEXT } from "../approval/words";
import { countText, plural } from "./count-text";
import { ACTION_ROWS, type ActionRow, type Actions } from "./figures";
import { percentText } from "./percent";

/** The end states in the words Operators already see on Tickets; in progress stands for the three waiting states. */
const ROW_TEXT: Record<ActionRow, string> = {
  succeeded: ACTION_STATE_TEXT.succeeded,
  failed: ACTION_STATE_TEXT.failed,
  unknown: ACTION_STATE_TEXT.unknown,
  rejected: ACTION_STATE_TEXT.rejected,
  superseded: ACTION_STATE_TEXT.superseded,
  stale: ACTION_STATE_TEXT.stale,
  in_progress: "In progress",
};

/** The words around the rows, shared by the page and the copied Markdown. */
export const ACTIONS_LABELS = { title: "Actions", rowHeader: "Where it stands", countHeader: "Actions", total: "Total", editRate: "Replies edited" } as const;

export interface ActionsBlock {
  rows: { row: ActionRow; label: string; count: string }[];
  /** Every Action the rows add up to. */
  total: string;
  /** "N of M approved Runs (x%)", or "no approved Runs". */
  editRate: string;
}

/** Where the cohort's Actions stand and how often the Operator edited a reply they approved, in the report's words. */
export function actionsBlock(actions: Actions): ActionsBlock {
  const total = ACTION_ROWS.reduce((sum, row) => sum + actions.byState[row], 0);
  return {
    rows: ACTION_ROWS.map((row) => ({ row, label: ROW_TEXT[row], count: countText(actions.byState[row]) })),
    total: plural(total, "Action", "Actions"),
    editRate:
      actions.approvedRuns === 0
        ? "no approved Runs"
        : `${countText(actions.editedRuns)} of ${plural(actions.approvedRuns, "approved Run", "approved Runs")} (${percentText(actions.editedRuns, actions.approvedRuns)})`,
  };
}
