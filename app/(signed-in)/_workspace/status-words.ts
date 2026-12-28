import type { ExecutionStage } from "../../../src/approval/execution-stage";
import type { TicketStatus } from "../../../src/db/schema";

const STATUS_WORDS: Record<TicketStatus, { text: string; tone: string }> = {
  processing: { text: "Waiting for the agent", tone: "text-slate-500" },
  awaiting_approval: { text: "Awaiting approval", tone: "text-amber-700" },
  executing: { text: "Approved, queued", tone: "text-emerald-700" },
  needs_operator: { text: "Needs you", tone: "text-rose-700" },
  answered: { text: "Answered", tone: "text-slate-500" },
  closed: { text: "Closed", tone: "text-slate-500" },
};

/**
 * A Ticket's status in plain words with its text colour. `stage`: the Run's `executionStage`, the
 * same one the green banner shows, so an executing Ticket says queued, running or that its reply
 * is waiting for the Inbox in step with it.
 */
export function ticketStatusWords(status: TicketStatus, input: { stage: ExecutionStage | null }): { text: string; tone: string } {
  if (status === "executing" && input.stage?.kind === "running") return { text: "Approved, running", tone: "text-emerald-700" };
  if (status === "executing" && input.stage?.kind === "waiting") return { text: "Approved, reply waiting for the Inbox", tone: "text-amber-700" };
  return STATUS_WORDS[status];
}
