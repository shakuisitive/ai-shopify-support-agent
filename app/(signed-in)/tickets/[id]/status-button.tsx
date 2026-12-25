"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import type { TicketStatus } from "../../../../src/db/schema";
import { closeTicketAction, reopenTicketAction, type StatusFormState } from "./actions";

const initialState: StatusFormState = { refused: null };

const REFUSAL_TEXT: Record<NonNullable<StatusFormState["refused"]>, string> = {
  executing: "A reply or order change is going out. Close it once that's done.",
  already_closed: "This Ticket is already closed.",
  stale: "Someone else changed this Ticket first. Nothing was changed.",
  not_closed: "This Ticket isn't closed any more. Nothing was changed.",
  unknown_ticket: "That Ticket no longer exists.",
};

/**
 * Close for an open Ticket, Reopen for a closed one, with a short note when nothing changed. Close
 * is greyed out while a reply or order change is going out; the server refuses it then anyway.
 */
export function StatusButton({ ticketId, status }: { ticketId: string; status: TicketStatus }) {
  const closed = status === "closed";
  const [state, action, pending] = useActionState(closed ? reopenTicketAction : closeTicketAction, initialState);

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="ticketId" value={ticketId} />
      <Button type="submit" variant="outline" size="sm" disabled={pending || status === "executing"}>
        {closed ? "Reopen" : "Close"}
      </Button>
      {state.refused ? (
        <p role="status" className="max-w-56 text-right text-xs text-slate-500">
          {REFUSAL_TEXT[state.refused]}
        </p>
      ) : null}
    </form>
  );
}
