import { cn } from "cn";
import type { TicketStatus } from "../../../src/db/schema";

const STATUS_STYLE: Record<TicketStatus, { text: string; tone: string }> = {
  processing: { text: "Waiting for the agent", tone: "text-slate-500" },
  awaiting_approval: { text: "Awaiting approval", tone: "text-amber-700" },
  executing: { text: "Approved, queued", tone: "text-emerald-700" },
  needs_operator: { text: "Needs you", tone: "text-rose-700" },
  answered: { text: "Answered", tone: "text-slate-500" },
  closed: { text: "Closed", tone: "text-slate-500" },
};

/** A Ticket's status in plain words; the raw status stays in the tooltip. */
export function StatusText({ status }: { status: TicketStatus }) {
  const style = STATUS_STYLE[status];
  return (
    <span title={status} className={cn("shrink-0 text-xs font-medium", style.tone)}>
      {style.text}
    </span>
  );
}
