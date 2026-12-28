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
 * A Ticket's status in plain words with its text colour. `replyWaiting`: an approved reply is held
 * back for a disconnected Inbox, which an executing Ticket says instead of "queued".
 */
export function ticketStatusWords(status: TicketStatus, input: { replyWaiting: boolean }): { text: string; tone: string } {
  if (status === "executing" && input.replyWaiting) return { text: "Approved, reply waiting for the Inbox", tone: "text-amber-700" };
  return STATUS_WORDS[status];
}
