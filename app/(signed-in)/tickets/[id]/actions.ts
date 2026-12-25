"use server";

import { refresh } from "next/cache";
import { appDb } from "../../../../src/db/app-db";
import { closeTicket, reopenTicket, type CloseTicketResult, type ReopenTicketResult } from "../../../../src/inbox/status";
import { requireOperator } from "../../../../src/operators/require-operator";

type Refusal = Extract<CloseTicketResult | ReopenTicketResult, { changed: false }>["why"];

/** Null after a change; otherwise why nothing changed, for a short note by the button. */
export type StatusFormState = { refused: Refusal | null };

/** Closes the Ticket named in the form as the signed-in Operator. */
export async function closeTicketAction(_previous: StatusFormState, form: FormData): Promise<StatusFormState> {
  const { operator } = await requireOperator({ onSignedOut: "unauthorized" });
  const result = await closeTicket({
    db: appDb(),
    ticketId: String(form.get("ticketId") ?? ""),
    operatorId: operator.id,
    now: new Date(),
  });
  refresh();
  return { refused: result.changed ? null : result.why };
}

/** Reopens the closed Ticket named in the form, putting it in Needs you. */
export async function reopenTicketAction(_previous: StatusFormState, form: FormData): Promise<StatusFormState> {
  const { operator } = await requireOperator({ onSignedOut: "unauthorized" });
  const result = await reopenTicket({
    db: appDb(),
    ticketId: String(form.get("ticketId") ?? ""),
    operatorId: operator.id,
    now: new Date(),
  });
  refresh();
  return { refused: result.changed ? null : result.why };
}
