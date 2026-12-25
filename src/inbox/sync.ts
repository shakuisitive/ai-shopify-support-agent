import { eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { inbox } from "../db/schema";
import type { InboxReader, ParsedMessage } from "./adapter";
import { SKIP_REASONS, type SkipReason } from "./filters";
import { ingestMessage } from "./ingest";

export type SyncResult =
  | { outcome: "not_connected" }
  /** The stored point is too old to read changes after. Nothing was written. */
  | { outcome: "history_expired" }
  | {
      outcome: "synced";
      /** Customer Messages stored. */
      ingested: number;
      /** Messages we sent stored: our own sends and Operators' replies from Gmail. */
      outbound: number;
      duplicate: number;
      skipped: Record<SkipReason, number>;
      gone: number;
    };

/**
 * One poll: reads the changes since the stored history point, ingests each message, and advances
 * the point. The writes and the new point commit together, so a crash re-reads rather than skips.
 * Writes one log line of counts, which never holds an address, subject, body or id.
 */
export async function syncInbox(input: {
  db: Db;
  adapter: InboxReader;
  now: Date;
  /** `INBOX_BODY_MAX_CHARS`. */
  bodyMaxChars: number;
  log?: (line: string) => void;
}): Promise<SyncResult> {
  const { db, adapter, now } = input;
  const log = input.log ?? ((line: string) => console.info(line));
  const [row] = await db.select().from(inbox);
  if (!row || row.state !== "connected") return { outcome: "not_connected" };

  const changes = await adapter.listChangesSince(row.historyPoint);
  if (changes.kind === "history_expired") {
    log("inbox sync: history expired");
    return { outcome: "history_expired" };
  }

  // Read every message before the transaction opens, so no adapter call waits on it.
  const fetched: ParsedMessage[] = [];
  let gone = 0;
  for (const change of changes.changes) {
    const message = await adapter.getMessage(change.messageId);
    if ("gone" in message) gone++;
    else fetched.push(message);
  }

  const result = await db.transaction(async (tx) => {
    const counts = { ingested: 0, outbound: 0, duplicate: 0 };
    const skipped = Object.fromEntries(SKIP_REASONS.map((r) => [r, 0])) as Record<SkipReason, number>;
    let latest = row.lastIngestedInternalDate;
    for (const message of fetched) {
      const ingested = await ingestMessage({
        db: tx,
        message,
        inbox: { address: row.address },
        bodyMaxChars: input.bodyMaxChars,
        now,
      });
      if (ingested.kind === "skipped") skipped[ingested.reason]++;
      else if (ingested.kind === "duplicate") counts.duplicate++;
      else {
        counts[ingested.direction === "inbound" ? "ingested" : "outbound"]++;
        if (!latest || message.internalDate > latest) latest = message.internalDate;
      }
    }
    await tx
      .update(inbox)
      .set({ historyPoint: changes.historyPoint, lastSyncedAt: now, lastIngestedInternalDate: latest })
      .where(eq(inbox.id, true));
    return { outcome: "synced", ...counts, skipped, gone } as const;
  });

  log(syncLogLine(result));
  return result;
}

function syncLogLine(result: Extract<SyncResult, { outcome: "synced" }>): string {
  const skipped = Object.entries(result.skipped)
    .filter(([, n]) => n > 0)
    .map(([reason, n]) => `${reason}=${n}`);
  return [
    "inbox sync:",
    `ingested=${result.ingested}`,
    `outbound=${result.outbound}`,
    `duplicate=${result.duplicate}`,
    `gone=${result.gone}`,
    `skipped=${Object.values(result.skipped).reduce((a, b) => a + b, 0)}`,
    ...skipped,
  ].join(" ");
}
