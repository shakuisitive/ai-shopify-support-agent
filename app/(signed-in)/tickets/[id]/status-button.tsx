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
};

/**
 * Close for an open Ticket, Reopen for a closed one, with a short note when nothing changed. The
 * form sends the status this page showed, so the change only applies to the Ticket as the Operator
 * saw it. Close is greyed out while a reply or order change is going out; the server refuses it then
 * anyway.
 */
export function StatusButton({ ticketId, status }: { ticketId: string; status: TicketStatus }) {
  const [state, action, pending] = useActionState(changeTicketStatusAction, initialState);

  return (
    <form action={action} className="flex shrink-0 items-center gap-2">
      <input type="hidden" name="ticketId" value={ticketId} />
      <input type="hidden" name="seenStatus" value={status} />
      {state.refused ? (
        <p role="status" className="max-w-64 text-right text-xs text-slate-500">
          {REFUSAL_TEXT[state.refused]}
        </p>
      ) : null}
      <Button type="submit" variant="outline" size="sm" disabled={pending || status === "executing"}>
        {status === "closed" ? "Reopen" : "Close"}
      </Button>
    </form>
  );
}
