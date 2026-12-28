import type { ActionState } from "../db/schema";
import type { RejectReason } from "../ledger/audit-entries";
import type { DecideRunResult } from "./decide-run";
import { EDITED_REPLY_MAX_CHARS } from "./reply-edit";
import type { CardAction, RunCard } from "./run-card";
import type { RunDecision } from "./run-decision";
import { REJECT_REASON_TEXT } from "./words";

/** Why a decision didn't apply: decideRun's refusals, or a form the decision bar couldn't have sent. */
export type DecisionRefusal = Extract<DecideRunResult, { ok: false }> | { ok: false; why: "unreadable_form" };

export type FormatTime = (date: Date) => string;

const NOTHING_RAN = "Nothing was sent or changed.";

/** "just now" within a minute of the decision, else its time. */
export function whenText(at: Date, now: Date, formatTime: FormatTime): string {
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
  /** Why the reply hasn't gone, since when and when it gives up, while it waits for a disconnected Inbox; else null. */
  waiting: string | null;
}

/** The green banner after a Run's plan was approved: who, when, the steps, and that it is queued. */
export function approvedBanner(
  decision: Pick<Extract<RunDecision, { kind: "approved" }>, "by" | "byOperatorId" | "at">,
  view: {
    viewerId: string;
    now: Date;
    formatTime: FormatTime;
    edited: boolean;
    steps: readonly string[];
    hasOrder: boolean;
    /** The reply's wait for a disconnected Inbox: since its first deferral, giving up `hours` later. */
    replyWaiting?: { since: Date; hours: number } | null;
  },
): ApprovedBanner {
  const mine = decision.byOperatorId === view.viewerId;
  const withEdit = view.edited ? (mine ? " with your edited reply" : " with an edited reply") : "";
  const waiting = view.replyWaiting ?? null;
  return {
    title: `Approved${withEdit} by ${decision.by}, ${whenText(decision.at, view.now, view.formatTime)}. ${waiting ? "The reply is waiting for the Inbox." : "Queued."}`,
    steps: view.steps,
    recheck: view.hasOrder
      ? "The order is re-checked first. If it changed since the agent looked, nothing runs and the Ticket comes back to you."
      : null,
    editedBy: view.edited ? `Edited by ${mine ? "you" : decision.by}` : null,
    waiting: waiting ? replyWaitingText(waiting, view.formatTime) : null,
  };
}

/** Why a reply hasn't gone, since when, and when it gives up, while it waits for a disconnected Inbox. */
export function replyWaitingText(waiting: { since: Date; hours: number }, formatTime: FormatTime): string {
  const givesUp = new Date(waiting.since.getTime() + waiting.hours * 3_600_000);
  return (
    `The Inbox is disconnected, so the reply hasn't been sent. It has waited since ${formatTime(waiting.since)}. ` +
    `Reconnect the Inbox in Settings and it goes out. If it is still disconnected at ${formatTime(givesUp)}, the reply won't be sent and the Ticket comes back to you.`
  );
}

export interface RejectedBanner {
  title: string;
  /** The Operator's note, shown in quotes, or null without one. */
  note: string | null;
  outcome: string;
}

/** The grey banner after a Run's plan was rejected: who, when, the reason and note, and that nothing ran. */
export function rejectedBanner(
  decision: { by: string; at: Date; reason: RejectReason | null; note: string | null },
  view: { now: Date; formatTime: FormatTime },
): RejectedBanner {
  const reason = decision.reason ? `: ${REJECT_REASON_TEXT[decision.reason]}` : "";
  return {
    title: `Rejected by ${decision.by}, ${whenText(decision.at, view.now, view.formatTime)}${reason}`,
    note: decision.note,
    outcome: `${NOTHING_RAN} The Ticket moved to Needs you.`,
  };
}

/** When the Run's approved reply was first held back for a disconnected Inbox; null while none is waiting. */
export function deferredReplySince(actions: readonly { kind: string; state: string; deferredSince: Date | null }[]): Date | null {
  return actions.find((a) => a.kind === "send_reply" && a.state === "approved" && a.deferredSince !== null)?.deferredSince ?? null;
}

/** States only a claimed Action reaches (a failed one may not have been claimed, but then the Ticket has moved on). */
const isClaimed = (state: ActionState) => state === "executing" || state === "succeeded" || state === "unknown";

export type ResultBanner = { kind: "approved"; banner: ApprovedBanner } | { kind: "rejected"; banner: RejectedBanner };

/**
 * The result banner over the Ticket's latest Run while the Ticket is where that decision put it:
 * approved and executing, or rejected and needing the Operator because of the rejection. Null
 * otherwise, so once the Ticket moves on (answered, reopened, another reason) the page shows it as
 * usual.
 */
export function resultBanner(
  card: Pick<RunCard, "decision" | "snapshot"> & {
    actions: readonly Pick<CardAction, "kind" | "state" | "editedText" | "deferredSince">[];
    planSteps: readonly { title: string }[];
  },
  ticket: { status: string; statusReasonCode: string | null },
  /** `replyDeferralHours`: `REPLY_DEFERRAL_HOURS`, for when a waiting reply gives up. */
  view: { viewerId: string; now: Date; formatTime: FormatTime; replyDeferralHours: number },
): ResultBanner | null {
  const { decision } = card;
  if (decision.kind === "approved" && ticket.status === "executing") {
    const deferredSince = deferredReplySince(card.actions);
    return {
      kind: "approved",
      banner: approvedBanner(decision, {
        ...view,
        edited: card.actions.some((a) => a.editedText !== null),
        steps: card.planSteps.map((step) => step.title),
        // The executor re-checks the order only before the Run's first claim.
        hasOrder: card.snapshot !== null && !card.actions.some((a) => isClaimed(a.state)),
        replyWaiting: deferredSince ? { since: deferredSince, hours: view.replyDeferralHours } : null,
      }),
    };
  }
  if (decision.kind === "rejected" && ticket.status === "needs_operator" && ticket.statusReasonCode === "rejected") {
    return { kind: "rejected", banner: rejectedBanner(decision, view) };
  }
  return null;
}
