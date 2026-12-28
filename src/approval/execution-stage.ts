import type { TicketStatus } from "../db/schema";
import { deferredReplySince } from "./decision-words";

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

type StageAction = { kind: string; state: string; retryOfActionId: string | null; deferredSince: Date | null };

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
