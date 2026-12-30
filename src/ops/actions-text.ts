import { ACTION_STATE_TEXT } from "../approval/words";
import type { ActionRow, Actions } from "./figures";
import { percentText } from "./percent";

/** The rows in the order the report lists them: the end states as the Action state mapping orders them, then in progress. */
const ROWS: readonly ActionRow[] = ["succeeded", "failed", "unknown", "rejected", "superseded", "stale", "in_progress"];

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

export interface ActionsBlock {
  rows: { row: ActionRow; label: string; count: string }[];
  /** Every Action the rows add up to. */
  total: string;
  /** "N of M approved Runs (x%)", or "no approved Runs". */
  editRate: string;
}

const countText = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many: string) => `${countText(n)} ${n === 1 ? one : many}`;

/** Where the cohort's Actions stand and how often the Operator edited a reply they approved, in the report's words. */
export function actionsBlock(actions: Actions): ActionsBlock {
  const total = ROWS.reduce((sum, row) => sum + actions.byState[row], 0);
  return {
    rows: ROWS.map((row) => ({ row, label: ROW_TEXT[row], count: countText(actions.byState[row]) })),
    total: plural(total, "Action", "Actions"),
    editRate:
      actions.approvedRuns === 0
        ? "no approved Runs"
        : `${countText(actions.editedRuns)} of ${plural(actions.approvedRuns, "approved Run", "approved Runs")} (${percentText(actions.editedRuns, actions.approvedRuns)})`,
  };
}
