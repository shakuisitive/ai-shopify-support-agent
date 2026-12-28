import { cn } from "cn";
import type { TicketStatus } from "../../../src/db/schema";
import { ticketStatusWords } from "./status-words";

/** A Ticket's status in plain words; the raw status stays in the tooltip. */
export function StatusText({ status, replyWaiting = false }: { status: TicketStatus; replyWaiting?: boolean }) {
  const words = ticketStatusWords(status, { replyWaiting });
  return (
    <span title={status} className={cn("shrink-0 text-xs font-medium", words.tone)}>
      {words.text}
    </span>
  );
}
