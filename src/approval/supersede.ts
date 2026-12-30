import { and, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions } from "../db/schema";
import type { ActivityKind } from "../inbox/ingest";
import { moveAction } from "./actions";

const INGESTION = { by: "ingestion" } as const;

/**
 * Ingestion's hook for new activity on a Ticket: a new customer Message or an Operator's reply from
 * Gmail. Every Action on the Ticket still waiting for approval, changes included, is withdrawn as
 * `superseded` with the activity as its reason, so the old plan can't be approved after the
 * customer wrote again or got an answer. Approved and executing Actions are left to run.
 *
 * Runs inside ingestion's transaction, with the Ticket's row locked, as decideRun's is: an approval
 * and new activity never interleave, and whichever locks first wins. An Action another move took
 * out of `awaiting_approval` first is skipped.
 */
export async function supersedeWaitingActions(input: {
  db: Db;
  ticketId: string;
  because: ActivityKind;
  now: Date;
}): Promise<void> {
  const { db, ticketId, because, now } = input;
  const waiting = await db
    .select({ id: actions.id })
    .from(actions)
    .where(and(eq(actions.ticketId, ticketId), eq(actions.state, "awaiting_approval")));
  for (const action of waiting) {
    const moved = await moveAction({
      db,
      actionId: action.id,
      from: "awaiting_approval",
      to: "superseded",
      actor: INGESTION,
      now,
      changes: { withdrawnBecause: because },
    });
    if (!moved.moved && moved.why === "not_allowed") throw new Error("ingestion may not supersede a waiting Action");
  }
}
