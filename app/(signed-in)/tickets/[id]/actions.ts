"use server";

import { refresh } from "next/cache";
import { appDb } from "../../../../src/db/app-db";
import { TICKET_STATUSES, type TicketStatus } from "../../../../src/db/schema";
import { closeTicket, reopenTicket, type CloseTicketResult, type ReopenTicketResult } from "../../../../src/inbox/status";
import { requireOperator } from "../../../../src/operators/require-operator";

/** `unreadable_form`: the form didn't carry a status the page could have shown, so nothing was tried. */
type Refusal = Extract<CloseTicketResult | ReopenTicketResult, { changed: false }>["why"] | "unreadable_form";

/** Null after a change; otherwise why nothing changed, for a short note by the button. */
export type StatusFormState = { refused: Refusal | null };

/**
 * Closes or reopens the Ticket named in the form as the signed-in Operator. The form carries the
 * status the page showed: a closed Ticket is reopened, any other is closed, and the change only
 * applies while the Ticket is still in that status.
 */
export async function changeTicketStatusAction(_previous: StatusFormState, form: FormData): Promise<StatusFormState> {
  const { operator } = await requireOperator({ onSignedOut: "unauthorized" });
  const seen = seenStatus(form.get("seenStatus"));
  if (!seen) return { refused: "unreadable_form" };
  const change = seen === "closed" ? reopenTicket : closeTicket;
  const result = await change({
    db: appDb(),
    ticketId: String(form.get("ticketId") ?? ""),
    from: seen,
    operatorId: operator.id,
    now: new Date(),
  });
  refresh();
  return { refused: result.changed ? null : result.why };
}

function seenStatus(value: FormDataEntryValue | null): TicketStatus | null {
  return TICKET_STATUSES.find((status) => status === value) ?? null;
}
