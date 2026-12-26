"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import type { TicketStatus } from "../../../../src/db/schema";
import { changeTicketStatusAction, type StatusFormState } from "./actions";

const initialState: StatusFormState = { refused: null };

const REFUSAL_TEXT: Record<NonNullable<StatusFormState["refused"]>, string> = {
  executing: "A reply or order change is going out. Close it once that's done.",
  already_closed: "This Ticket is already closed.",
  changed_since_seen: "This Ticket changed since you opened it. Nothing was changed.",
  not_closed: "This Ticket isn't closed any more. Nothing was changed.",
  unknown_ticket: "That Ticket no longer exists.",
  unreadable_form: "Something went wrong. Reload the page and try again.",
};

/**
 * Close for an open Ticket, Reopen for a closed one, with a short note when nothing changed. The
 * form sends the status this page showed, so the change only applies to the Ticket as the Operator
 * saw it. Close is greyed out while a reply or order change is going out; the server refuses it then
 * anyway. A note stays until the next click: after a refusal the page shows the fresh state, and the
 * note says why it differs from what the Operator clicked on.
 */
export function StatusButton({ ticketId, status }: { ticketId: string; status: TicketStatus }) {
  const [state, action, pending] = useActionState(changeTicketStatusAction, initialState);

  return (
    <form action={action} className="relative shrink-0">
      <input type="hidden" name="ticketId" value={ticketId} />
      <input type="hidden" name="seenStatus" value={status} />
      <Button type="submit" variant="outline" size="sm" disabled={pending || status === "executing"}>
        {status === "closed" ? "Reopen" : "Close"}
      </Button>
      {/* Floats under the button, so a note never stretches the fixed-height header. */}
      {state.refused ? (
        <p
          role="status"
          className="absolute top-full right-0 z-10 mt-2 w-64 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 shadow-sm"
        >
          {REFUSAL_TEXT[state.refused]}
        </p>
      ) : null}
    </form>
  );
}
