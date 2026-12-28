import { deferredReplySince, replyWaitingText, whenText, type FormatTime } from "./decision-words";
import { INBOX_DISCONNECTED_NOTE } from "./needs-you";
import type { RetrySendResult } from "./retry-send";

const NOTHING_SENT = "Nothing was sent.";

/** What a Retry send form carries, or null when it holds anything the button couldn't have sent. */
export function readRetryForm(form: FormData): { failedActionId: string } | null {
  const actionId = form.get("actionId");
  return typeof actionId === "string" && actionId ? { failedActionId: actionId } : null;
}

/** Null once the retry is queued; otherwise why it wasn't, in plain words that say nothing went out. */
export function retryNotice(result: RetrySendResult | { ok: false; why: "unreadable_form" }, formatTime: FormatTime): string | null {
  if (result.ok) return null;
  switch (result.why) {
    case "already_retried":
      return `Already retried by ${result.by} at ${formatTime(result.at)}. Your retry wasn't sent.`;
    case "not_retryable":
      return `This reply can't be retried any more. ${NOTHING_SENT}`;
    case "changed_since_seen":
      return `This Ticket changed since you opened it: a new email came in or someone replied from Gmail. ${NOTHING_SENT}`;
    case "inbox_disconnected":
      return `${INBOX_DISCONNECTED_NOTE} ${NOTHING_SENT}`;
    case "unreadable_form":
      return `Something went wrong. Reload the page and try again. ${NOTHING_SENT}`;
  }
}

export interface RetryQueuedBanner {
  title: string;
  lines: string[];
}

/**
 * The green banner while a retried reply waits to go out: who retried it, when, and that it is
 * queued, or, while it waits for a disconnected Inbox, since when and when it gives up. Null unless
 * the Ticket is `executing` on a retry that hasn't run yet.
 */
export function retryQueuedBanner(
  input: {
    ticket: { status: string };
    actions: readonly { id: string; kind: string; state: string; retryOfActionId: string | null; deferredSince: Date | null }[];
    /** Each retry's Operator and time, by the new Action's id. */
    retries: ReadonlyMap<string, { by: string; at: Date }>;
  },
  /** `replyDeferralHours`: `REPLY_DEFERRAL_HOURS`, for when a waiting reply gives up. */
  view: { now: Date; formatTime: FormatTime; replyDeferralHours: number },
): RetryQueuedBanner | null {
  if (input.ticket.status !== "executing") return null;
  const waiting = input.actions.find((a) => a.retryOfActionId !== null && (a.state === "approved" || a.state === "executing"));
  const retry = waiting ? input.retries.get(waiting.id) : undefined;
  if (!waiting || !retry) return null;
  const since = deferredReplySince([waiting]);
  const lines = ["It goes out again as a new send; nothing on the order runs again.", "The Ticket is answered when it's sent."];
  return {
    title: `Reply retried by ${retry.by}, ${whenText(retry.at, view.now, view.formatTime)}. ${since ? "The reply is waiting for the Inbox." : "Queued."}`,
    lines: since ? [replyWaitingText({ since, hours: view.replyDeferralHours }, view.formatTime), ...lines] : lines,
  };
}
