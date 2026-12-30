import { cn } from "cn";
import type { ExecutionStage } from "../../../src/approval/execution-stage";
import type { TicketStatus } from "../../../src/db/schema";
import { ticketStatusWords } from "./status-words";

/** A Ticket's status in plain words; the raw status stays in the tooltip. */
export function StatusText({ status, stage = null }: { status: TicketStatus; stage?: ExecutionStage | null }) {
  const words = ticketStatusWords(status, { stage });
  return (
    <span title={status} className={cn("shrink-0 text-xs font-medium", words.tone)}>
      {words.text}
    </span>
  );
}
