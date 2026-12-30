import { eq } from "drizzle-orm";
import type { Db } from "../../db/db";
import { actions } from "../../db/schema";
import { buildSendReply, serialisePayload } from "../../store/actions";

/**
 * Stores bare reply Actions of a Run, waiting for approval, without their audit entries: for tests
 * of the audit trail itself, whose entries must name Actions that exist. They follow any the Run
 * already has.
 */
export async function addActionRows(db: Db, input: { ticketId: string; runId: string; ids: readonly string[]; at?: Date }): Promise<void> {
  const at = input.at ?? new Date("2026-12-27T08:00:00Z");
  const existing = await db.$count(actions, eq(actions.runId, input.runId));
  await db.insert(actions).values(
    input.ids.map((id, i) => ({
      id,
      runId: input.runId,
      ticketId: input.ticketId,
      kind: "send_reply" as const,
      seq: existing + i + 1,
      payload: serialisePayload(buildSendReply({ actionId: id, ticketId: input.ticketId, text: "It ships today." })),
      state: "awaiting_approval" as const,
      stateChangedAt: at,
    })),
  );
}
