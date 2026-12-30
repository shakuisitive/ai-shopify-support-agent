"use server";

import { refresh } from "next/cache";
import { readSettleForm, settleNotice } from "../../../../src/approval/settle-form";
import { settleUnknown } from "../../../../src/approval/settle-unknown";
import { appDb } from "../../../../src/db/app-db";
import { requireOperator } from "../../../../src/operators/require-operator";

/** Null after the answer was recorded; otherwise why it wasn't, in plain words. */
export type SettleFormState = { notice: string | null };

/**
 * Records the signed-in Operator's It happened / It didn't happen on an Action whose outcome was
 * unclear. Only an Action still `unknown` is settled; nothing is sent or changed either way, and
 * the page refreshes to show where it now stands.
 */
export async function settleUnknownAction(_previous: SettleFormState, form: FormData): Promise<SettleFormState> {
  const { operator } = await requireOperator({ onSignedOut: "unauthorized" });
  const read = readSettleForm(form);
  if (!read) return { notice: settleNotice({ settled: false, why: "unreadable_form" }) };
  const result = await settleUnknown({ db: appDb(), ...read, operatorId: operator.id, now: new Date() });
  refresh();
  return { notice: settleNotice(result) };
}
