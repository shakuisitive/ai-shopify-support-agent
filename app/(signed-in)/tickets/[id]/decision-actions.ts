"use server";

import { refresh } from "next/cache";
import { decideRun } from "../../../../src/approval/decide-run";
import { readDecisionForm } from "../../../../src/approval/decision-form";
import { refusalText } from "../../../../src/approval/decision-words";
import { leftToTheSweep } from "../../../../src/approval/jobs";
import { appDb } from "../../../../src/db/app-db";
import { requireOperator } from "../../../../src/operators/require-operator";
import { formatStoreTime } from "../../format-time";

/** Null after a decision applied; otherwise why it didn't, in plain words. */
export type DecisionFormState = { notice: string | null };

/**
 * Applies the signed-in Operator's decision on the Run named in the form: approve, approve with
 * an edited reply, or reject with a reason and note. The form carries the Run the Operator saw; a
 * Run and its plan never change, so the decision applies only while that plan still waits and the
 * Ticket still awaits approval. Anything else is refused with nothing changed, and the page
 * refreshes to show where the Ticket now stands.
 */
export async function decideRunAction(_previous: DecisionFormState, form: FormData): Promise<DecisionFormState> {
  const { operator } = await requireOperator({ onSignedOut: "unauthorized" });
  const read = readDecisionForm(form);
  if (!read) return { notice: refusalText({ ok: false, why: "unreadable_form" }, formatStoreTime) };
  const result = await decideRun({
    db: appDb(),
    runId: read.runId,
    operatorId: operator.id,
    decision: read.decision,
    now: new Date(),
    jobs: leftToTheSweep,
  });
  refresh();
  return { notice: result.ok ? null : refusalText(result, formatStoreTime) };
}
