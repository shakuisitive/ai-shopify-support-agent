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
  return changeStatus(closeTicket, operator.id, form);
}

/** Reopens the closed Ticket named in the form, putting it in needs_operator. */
export async function reopenTicketAction(_previous: StatusFormState, form: FormData): Promise<StatusFormState> {
  const { operator } = await requireOperator({ onSignedOut: "unauthorized" });
  return changeStatus(reopenTicket, operator.id, form);
}

async function changeStatus(
  change: typeof closeTicket | typeof reopenTicket,
  operatorId: string,
  form: FormData,
): Promise<StatusFormState> {
  const result = await change({ db: appDb(), ticketId: String(form.get("ticketId") ?? ""), operatorId, now: new Date() });
  refresh();
  return { refused: result.changed ? null : result.why };
}
