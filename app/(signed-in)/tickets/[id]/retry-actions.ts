"use server";

import { refresh } from "next/cache";
import { leftToTheSweep } from "../../../../src/approval/jobs";
import { retrySend } from "../../../../src/approval/retry-send";
import { readRetryForm, retryNotice } from "../../../../src/approval/retry-words";
import { appDb } from "../../../../src/db/app-db";
import { requireOperator } from "../../../../src/operators/require-operator";
import { formatStoreTime } from "../../format-time";
import { currentInboxStatus } from "../../_workspace/current-inbox-status";

/** Null once the retry was queued; otherwise why it wasn't, in plain words. */
export type RetryFormState = { notice: string | null };

/**
 * The signed-in Operator's Retry send on a reply that didn't go through: a new reply with the
 * approved text is queued for the worker, which picks it up on its next sweep. A second retry of
 * the same reply, by anyone, is refused and told who retried it first; the page refreshes to show
 * where the Ticket now stands.
 */
export async function retrySendAction(_previous: RetryFormState, form: FormData): Promise<RetryFormState> {
  const { operator } = await requireOperator({ onSignedOut: "unauthorized" });
  const read = readRetryForm(form);
  if (!read) return { notice: retryNotice({ ok: false, why: "unreadable_form" }, formatStoreTime) };
  const inbox = await currentInboxStatus();
  const result = await retrySend({
    db: appDb(),
    failedActionId: read.failedActionId,
    operatorId: operator.id,
    inboxConnected: inbox.kind !== "disconnected",
    now: new Date(),
    jobs: leftToTheSweep,
  });
  refresh();
  return { notice: retryNotice(result, formatStoreTime) };
}
