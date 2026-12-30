"use server";

import { redirect } from "next/navigation";
import { supersedeWaitingActions } from "../../../../src/approval/supersede";
import { loadEnv } from "../../../../src/config/env";
import { appDb } from "../../../../src/db/app-db";
import { devToolsRefusal, simulateEmail, type SimulateEmailError } from "../../../../src/inbox/dev-tools";
import { requireOperator } from "../../../../src/operators/require-operator";

export type SimulateFormState = { error: SimulateEmailError | null };

/** Queues a fake customer email in the local mailbox, runs one sync, and opens the Ticket it landed on. */
export async function simulateEmailAction(_previous: SimulateFormState, form: FormData): Promise<SimulateFormState> {
  await requireOperator({ onSignedOut: "unauthorized" });
  const settings = loadEnv();
  const refusal = devToolsRefusal(settings, { needsLocalAdapter: true });
  if (refusal) return { error: refusal };
  const replyTo = String(form.get("replyToTicketId") ?? "");
  const result = await simulateEmail({
    db: appDb(),
    settings,
    now: new Date(),
    log: (line) => console.info(line),
    onActivity: supersedeWaitingActions,
    email: {
      fromAddress: String(form.get("fromAddress") ?? ""),
      fromName: String(form.get("fromName") ?? ""),
      subject: String(form.get("subject") ?? ""),
      body: String(form.get("body") ?? ""),
      replyToTicketId: replyTo === "" ? null : replyTo,
    },
  });
  if (!result.ok) return { error: result.error };
  redirect(`/tickets/${result.ticketId}`);
}
