import type { RejectReason } from "../ledger/audit-entries";
import type { DecideRunResult } from "./decide-run";
import { EDITED_REPLY_MAX_CHARS } from "./reply-edit";
import type { RunDecision } from "./run-decision";
import { REJECT_REASON_TEXT } from "./words";

/** Why a decision didn't apply: decideRun's refusals, or a form the decision bar couldn't have sent. */
export type DecisionRefusal = Extract<DecideRunResult, { ok: false }> | { ok: false; why: "unreadable_form" };

type FormatTime = (date: Date) => string;

const NOTHING_RAN = "Nothing was sent or changed.";

/** "just now" within a minute of the decision, else its time. */
function whenText(at: Date, now: Date, formatTime: FormatTime): string {
  return now.getTime() - at.getTime() < 60_000 ? "just now" : formatTime(at);
}

/** What the Operator is told when their decision didn't apply, in plain words; it always says nothing ran. */
export function refusalText(refusal: DecisionRefusal, formatTime: FormatTime): string {
  switch (refusal.why) {
    case "already_decided":
      return `Already decided by ${refusal.by} at ${formatTime(refusal.at)}: ${refusal.decision}. Your decision wasn't applied.`;
    case "withdrawn":
      return `This plan was withdrawn before anyone decided. ${NOTHING_RAN}`;
    case "changed_since_seen":
      return `This Ticket changed since you opened it: a new email came in or someone replied from Gmail. ${NOTHING_RAN}`;
    case "invalid_edit":
      return `Your edited reply can't replace the draft: it's blank, the same as the draft, or over ${EDITED_REPLY_MAX_CHARS.toLocaleString("en-US")} characters. ${NOTHING_RAN}`;
    case "nothing_to_decide":
      return `There's no plan waiting for a decision on this Ticket. ${NOTHING_RAN}`;
    case "unreadable_form":
      return `Something went wrong. Reload the page and try again. ${NOTHING_RAN}`;
  }
}

export interface ApprovedBanner {
  title: string;
  /** The plan's steps in order. */
  steps: readonly string[];
  /** Null when the Run read no order, so there is none to re-check. */
  recheck: string | null;
  /** The mark on an edited reply, or null when the draft goes out as written. */
  editedBy: string | null;
}

/** The green banner after a Run's plan was approved: who, when, the steps, and that it is queued. */
export function approvedBanner(
  decision: Pick<Extract<RunDecision, { kind: "approved" }>, "by" | "byOperatorId" | "at">,
  view: { viewerId: string; now: Date; formatTime: FormatTime; edited: boolean; steps: readonly string[]; hasOrder: boolean },
): ApprovedBanner {
  const mine = decision.byOperatorId === view.viewerId;
  const withEdit = view.edited ? (mine ? " with your edited reply" : " with an edited reply") : "";
  return {
    title: `Approved${withEdit} by ${decision.by}, ${whenText(decision.at, view.now, view.formatTime)}. Queued.`,
    steps: view.steps,
    recheck: view.hasOrder
      ? "The order is re-checked first. If it changed since the agent looked, nothing runs and the Ticket comes back to you."
      : null,
    editedBy: view.edited ? `Edited by ${mine ? "you" : decision.by}` : null,
  };
}

/** The grey banner after a Run's plan was rejected: who, when, the reason and note, and that nothing ran. */
export function rejectedBanner(
  decision: { by: string; at: Date; reason: RejectReason | null; note: string | null },
  view: { now: Date; formatTime: FormatTime },
): { title: string; note: string | null; outcome: string } {
  const reason = decision.reason ? `: ${REJECT_REASON_TEXT[decision.reason]}` : "";
  return {
    title: `Rejected by ${decision.by}, ${whenText(decision.at, view.now, view.formatTime)}${reason}`,
    note: decision.note,
    outcome: `${NOTHING_RAN} The Ticket moved to Needs you.`,
  };
}
