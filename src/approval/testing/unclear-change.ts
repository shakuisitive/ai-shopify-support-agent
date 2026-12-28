import { randomUUIDv7 } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/db";
import { tickets, type ActionState } from "../../db/schema";
import { buildSendReply, buildUpdateShippingAddress, serialisePayload } from "../../store/actions";
import { createActions, moveAction } from "../actions";
import { ticketWithRun } from "./ticket-with-run";

const EXECUTOR = { by: "executor" } as const;

/**
 * An Auto Run on order #5002 whose address change was claimed and ended in `changeState` (with the
 * failure text "fetch failed mid-request" unless it succeeded), its reply withdrawn behind it and
 * the Ticket handed to the Operator, as the executor leaves them. Times are seconds after `start`.
 */
export async function changeEndedIn(db: Db, changeState: Extract<ActionState, "unknown" | "failed" | "succeeded">, start: Date) {
  const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
  const { ticketId, runId } = await ticketWithRun(db, start);
  const change = buildUpdateShippingAddress({
    actionId: randomUUIDv7(),
    ticketId,
    orderId: "gid://shopify/Order/5002",
    address: { address1: "12 Elm Street", address2: null, city: "Albany", provinceCode: "NY", zip: "12207", countryCode: "US" },
  });
  const reply = buildSendReply({ actionId: randomUUIDv7(), ticketId, text: "Your order now goes to 12 Elm Street." });
  await createActions({
    db,
    runId,
    actions: [
      { id: change.actionId, ticketId, kind: "update_shipping_address", seq: 1, payload: serialisePayload(change) },
      { id: reply.actionId, ticketId, kind: "send_reply", seq: 2, payload: serialisePayload(reply) },
    ],
    state: "approved",
    actor: { by: "routing_rules" },
    now: at(1),
  });
  await moveAction({ db, actionId: change.actionId, from: "approved", to: "executing", actor: EXECUTOR, now: at(2) });
  await moveAction({
    db,
    actionId: change.actionId,
    from: "executing",
    to: changeState,
    actor: EXECUTOR,
    now: at(3),
    changes: changeState === "succeeded" ? {} : { failureText: "fetch failed mid-request" },
  });
  await moveAction({
    db,
    actionId: reply.actionId,
    from: "approved",
    to: "superseded",
    actor: EXECUTOR,
    now: at(3),
    changes: { withdrawnBecause: "change_did_not_succeed" },
  });
  await db.update(tickets).set({ status: "needs_operator", statusReasonCode: "action_failed" }).where(eq(tickets.id, ticketId));
  return { ticketId, runId, changeId: change.actionId, replyId: reply.actionId };
}
