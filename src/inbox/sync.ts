import { eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { inbox } from "../db/schema";
import type { InboxReader, ParsedMessage } from "./adapter";
import { ingestMessage } from "./ingest";

export type SyncResult =
  | { outcome: "not_connected" }
  /** The stored point is too old to read changes after. Nothing was written. */
  | { outcome: "history_expired" }
  | { outcome: "synced"; ingested: number; duplicate: number; skipped: number; gone: number };

/**
 * One poll: reads the changes since the stored history point, ingests each message, and advances
 * the point. The writes and the new point commit together, so a crash re-reads rather than skips.
 */
export async function syncInbox(input: { db: Db; adapter: InboxReader; now: Date }): Promise<SyncResult> {
  const { db, adapter, now } = input;
  const [row] = await db.select().from(inbox);
  if (!row || row.state !== "connected") return { outcome: "not_connected" };

  const changes = await adapter.listChangesSince(row.historyPoint);
  if (changes.kind === "history_expired") return { outcome: "history_expired" };

  // Read every message before the transaction opens, so no adapter call waits on it.
  const fetched: ParsedMessage[] = [];
  let gone = 0;
  for (const change of changes.changes) {
    const message = await adapter.getMessage(change.messageId);
    if ("gone" in message) gone++;
    else fetched.push(message);
  }

  return db.transaction(async (tx) => {
    const counts = { ingested: 0, duplicate: 0, skipped: 0 };
    let latest = row.lastIngestedInternalDate;
    for (const message of fetched) {
      const result = await ingestMessage({ db: tx, message, inbox: { address: row.address }, now });
      counts[result.kind]++;
      if (result.kind === "ingested" && (!latest || message.internalDate > latest)) latest = message.internalDate;
    }
    await tx
      .update(inbox)
      .set({ historyPoint: changes.historyPoint, lastSyncedAt: now, lastIngestedInternalDate: latest })
      .where(eq(inbox.id, true));
    return { outcome: "synced", ...counts, gone } as const;
  });
}
