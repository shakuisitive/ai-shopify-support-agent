import { and, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { inbox, type InboxAdapterKind } from "../db/schema";

/** Whether the recorded Inbox uses this adapter and is connected. */
export async function isInboxConnected(db: Db, kind: InboxAdapterKind): Promise<boolean> {
  const [row] = await db.select({ adapter: inbox.adapter, state: inbox.state }).from(inbox);
  return row?.adapter === kind && row.state === "connected";
}

/**
 * Marks the Inbox disconnected after Google refused the stored grant, keeping the token for a
 * reconnect to replace. An Inbox already marked keeps the time it was first marked.
 */
export async function markInboxDisconnected(db: Db, now: Date): Promise<void> {
  await db
    .update(inbox)
    .set({ state: "disconnected", disconnectedAt: now })
    .where(and(eq(inbox.id, true), eq(inbox.state, "connected")));
}
