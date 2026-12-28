import type { Db } from "../db/db";
import { moveAction } from "./actions";

export type SettleUnknownResult =
  | { settled: true; state: "succeeded" | "failed" }
  /** The Action isn't `unknown` (settled already, by a colleague or by reconcile, or never unclear), or doesn't exist. */
  | { settled: false; why: "not_unknown" };

/**
 * The Operator's word on an Action whose outcome was unclear, after checking Shopify or Gmail:
 * "It happened" (`unknown` → `succeeded`) or "It didn't happen" (`unknown` → `failed`), in one
 * audit entry naming them. It triggers nothing: nothing is sent, changed or retried, and the
 * Ticket's status stays where it is. The entry makes the Ticket's Resolution Operator-handled and
 * lifts the hold on later Auto Runs. Anything not `unknown` is left as it is.
 */
export async function settleUnknown(input: {
  db: Db;
  actionId: string;
  operatorId: string;
  happened: boolean;
  now: Date;
}): Promise<SettleUnknownResult> {
  const state = input.happened ? "succeeded" : "failed";
  const moved = await moveAction({
    db: input.db,
    actionId: input.actionId,
    from: "unknown",
    to: state,
    actor: { by: "operator", operatorId: input.operatorId },
    now: input.now,
  });
  return moved.moved ? { settled: true, state } : { settled: false, why: "not_unknown" };
}
