import type { ActionState, TicketStatus } from "../db/schema";

/**
 * Where an approved Run is after the Operator's decision, read from its Actions on each page load:
 * queued for the executor, running, its reply waiting for a disconnected Inbox, done (the Ticket is
 * answered) or come back to the Operator (Needs you). The Ticket header and the green banner both
 * read it, so they always agree.
 */
export type ExecutionStage =
  | { kind: "queued" }
  | { kind: "running" }
  | { kind: "waiting"; since: Date }
  | { kind: "done" }
  | { kind: "came_back" };

/** The stages while the Ticket is still `executing`, which the green banners show. */
export type LiveStage = Extract<ExecutionStage, { kind: "queued" | "running" | "waiting" }>;

type StageAction = { kind: string; state: ActionState; retryOfActionId: string | null; deferredSince: Date | null };

/**
 * The Run's stage from the Ticket's status and the Run's Actions in `seq` order. While executing, a
 * retried reply is judged by the latest retry alone, since nothing else of the Run runs again.
 * Queued until the executor touches an Action, then running until the Ticket is handed on; a reply
 * held back for a disconnected Inbox reads as waiting. Null outside the approve-and-run stretch.
 */
export function executionStage(status: TicketStatus, actions: readonly StageAction[]): ExecutionStage | null {
  switch (status) {
    case "answered":
      return { kind: "done" };
    case "needs_operator":
      return { kind: "came_back" };
    case "executing":
      return liveStage(actions);
    default:
      return null;
  }
}

function liveStage(actions: readonly StageAction[]): LiveStage {
  const latestRetry = actions.findLast((a) => a.retryOfActionId !== null);
  const live = latestRetry ? [latestRetry] : actions;
  if (live.some((a) => a.state === "executing")) return { kind: "running" };
  const since = deferredReplySince(live);
  if (since) return { kind: "waiting", since };
  return live.every((a) => a.state === "approved") ? { kind: "queued" } : { kind: "running" };
}

/** When the Run's approved reply was first held back for a disconnected Inbox; null while none is waiting. */
export function deferredReplySince(actions: readonly { kind: string; state: ActionState; deferredSince: Date | null }[]): Date | null {
  return actions.find((a) => a.kind === "send_reply" && a.state === "approved" && a.deferredSince !== null)?.deferredSince ?? null;
}

/** Banner text that changes as the Run moves on, with every version it can take, so the banner keeps the tallest one's height. */
export interface LiveText {
  text: string;
  versions: readonly string[];
}

/**
 * `words` for the stage now, and for each stage a still-executing Run can be in. The waiting version
 * the Run isn't in uses `now` as its start, which reads as long as the real one.
 */
export function liveText(stage: LiveStage, now: Date, words: (stage: LiveStage) => string): LiveText {
  const stages: LiveStage[] = [{ kind: "queued" }, { kind: "running" }, stage.kind === "waiting" ? stage : { kind: "waiting", since: now }];
  return { text: words(stage), versions: stages.map(words) };
}

/** The title's last sentence for each stage. */
export function stageTitleWord(stage: LiveStage): string {
  switch (stage.kind) {
    case "queued":
      return "Queued.";
    case "running":
      return "Running.";
    case "waiting":
      return "The reply is waiting for the Inbox.";
  }
}

/** A Ticket stage at or after the executor starts, as the green banners show it; null once it has moved on. */
export function liveStageOf(stage: ExecutionStage | null): LiveStage | null {
  return stage && (stage.kind === "queued" || stage.kind === "running" || stage.kind === "waiting") ? stage : null;
}
