import { liveStageOf, liveText, replyWaitingText, stageTitleWord, whenText, type FormatTime, type LiveText } from "./decision-words";
import type { ExecutionStage } from "./execution-stage";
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
  /** Who retried it and when, then the stage: queued, running or waiting for the Inbox. */
  title: LiveText;
  /** What happens next at this stage, or since when it waits and when it gives up. */
  note: LiveText;
  lines: string[];
}

/**
 * The green banner while a retried reply goes out: who retried it, when, and the stage it is at,
 * the same stages an approved plan moves through. Null unless the Ticket is `executing` on a retry.
 */
export function retryQueuedBanner(
  input: {
    ticket: { status: string };
    actions: readonly { id: string; retryOfActionId: string | null }[];
    /** Each retry's Operator and time, by the new Action's id. */
    retries: ReadonlyMap<string, { by: string; at: Date }>;
  },
  /** `stage`: the Run's `executionStage`, the same one the Ticket header shows. `replyDeferralHours`: `REPLY_DEFERRAL_HOURS`. */
  view: { now: Date; formatTime: FormatTime; replyDeferralHours: number; stage: ExecutionStage | null },
): RetryQueuedBanner | null {
  const stage = liveStageOf(view.stage);
  if (input.ticket.status !== "executing" || !stage) return null;
  const latest = input.actions.findLast((a) => a.retryOfActionId !== null);
  const retry = latest ? input.retries.get(latest.id) : undefined;
  if (!retry) return null;
  const who = `Reply retried by ${retry.by}, ${whenText(retry.at, view.now, view.formatTime)}.`;
  return {
    title: liveText(stage, view.now, (s) => `${who} ${stageTitleWord(s)}`),
    note: liveText(stage, view.now, (s) => {
      switch (s.kind) {
        case "queued":
          return "It hasn't been sent yet. The Ticket is answered when it's sent.";
        case "running":
          return "It's being sent now. The Ticket is answered when it's sent, or comes back to you if it fails.";
        case "waiting":
          return replyWaitingText({ since: s.since, hours: view.replyDeferralHours }, view.formatTime);
      }
    }),
    lines: ["It goes out again as a new send; nothing on the order runs again."],
  };
}
