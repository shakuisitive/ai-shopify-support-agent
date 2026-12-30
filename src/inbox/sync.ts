import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/db";
import { inbox } from "../db/schema";
import { InboxAdapterError, type InboxChange, type InboxReader, type ParsedMessage } from "./adapter";
import { SKIP_REASONS, type SkipReason } from "./filters";
import { markInboxDisconnected } from "./inbox-connection";
import { ingestMessage, type OnActivity } from "./ingest";

export type SyncResult =
  /** No Inbox is recorded for this adapter, or it is disconnected: nothing was read. */
  | { outcome: "not_connected" }
  /** Google refused the stored grant. The Inbox is now marked disconnected until it is reconnected. */
  | { outcome: "disconnected" }
  /**
   * Gmail couldn't be read: `transient` for a network error, timeout, 5xx or rate limit, `unexpected`
   * for any other refusal. Nothing was written, so the next poll reads the same mail again.
   */
  | { outcome: "failed"; kind: "transient" | "unexpected" }
  | {
      outcome: "synced";
      /** Customer Messages stored. */
      ingested: number;
      /** Messages we sent stored: our own sends and Operators' replies from Gmail. */
      outbound: number;
      duplicate: number;
      skipped: Record<SkipReason, number>;
      gone: number;
      /**
       * Set when the stored point had expired and recent Inbox mail was listed instead. `capped`:
       * the list stopped at `INBOX_RESYNC_MAX_PAGES`, so older mail may have been left out.
       */
      resync: { capped: boolean } | null;
    };

type Synced = Extract<SyncResult, { outcome: "synced" }>;

/** What a sync reads before writing: the messages to fetch and the point to move to. */
interface ChangesToIngest {
  changes: InboxChange[];
  historyPoint: string;
  resync: Synced["resync"];
}

/**
 * One poll: reads the changes since the stored history point, ingests each message, and advances
 * the point. When the point has expired it resyncs instead: it lists Inbox mail newer than the last
 * ingested Message (up to `INBOX_RESYNC_MAX_PAGES` pages) and moves the point to Gmail's current one.
 *
 * Every message is read before anything is written, and the writes and the new point commit
 * together, so a failure or a crash part way leaves the point where it was and the next poll reads
 * the same mail again; message ids already stored are ignored. A point another sync moved meanwhile
 * is left as that sync set it. `onActivity` runs for each new customer Message and Operator reply
 * inside the same transaction (see {@link ingestMessage}).
 *
 * An `invalid_grant` marks the Inbox disconnected and keeps its token for a reconnect to replace;
 * the next polls skip until then. Writes one log line of counts, which never holds an address,
 * subject, body or id.
 */
export async function syncInbox(input: {
  db: Db;
  adapter: InboxReader;
  now: Date;
  /** `INBOX_ONLY_TO`: when set, only mail sent to this address opens a Ticket. */
  onlyTo?: string | null;
  /** `INBOX_BODY_MAX_CHARS`. */
  bodyMaxChars: number;
  /** Receives the one counts-only line each sync writes. */
  log: (line: string) => void;
  /** Runs for new activity on a Ticket, inside the transaction that stores the Message. */
  onActivity: OnActivity;
}): Promise<SyncResult> {
  const { db, adapter, now, log } = input;
  const [row] = await db.select().from(inbox);
  if (!row || row.state !== "connected" || row.adapter !== adapter.kind) {
    log("inbox sync: not connected");
    return { outcome: "not_connected" };
  }

  let read: ChangesToIngest;
  const fetched: ParsedMessage[] = [];
  let gone = 0;
  try {
    read = await readChanges(adapter, row);
    // Read every message before the transaction opens, so no adapter call waits on it.
    for (const change of read.changes) {
      const message = await adapter.getMessage(change.messageId);
      if ("gone" in message) gone++;
      else fetched.push(message);
    }
  } catch (error) {
    if (!(error instanceof InboxAdapterError)) throw error;
    if (error.kind === "disconnected") {
      await markInboxDisconnected(db, now);
      log("inbox sync: disconnected");
      return { outcome: "disconnected" };
    }
    log(`inbox sync: ${error.kind}_errors=1`);
    return { outcome: "failed", kind: error.kind };
  }

  const result = await db.transaction(async (tx): Promise<Synced> => {
    const counts = { ingested: 0, outbound: 0, duplicate: 0 };
    const skipped = Object.fromEntries(SKIP_REASONS.map((r) => [r, 0])) as Record<SkipReason, number>;
    let latest = row.lastIngestedInternalDate;
    for (const message of fetched) {
      // Filtered on the labels of the fetched message, never on those the change list guessed.
      const ingested = await ingestMessage({
        db: tx,
        message,
        inbox: { address: row.address, onlyTo: input.onlyTo ?? null },
        bodyMaxChars: input.bodyMaxChars,
        now,
        onActivity: input.onActivity,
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
      .set({
        historyPoint: sql`case when ${inbox.historyPoint} = ${row.historyPoint} then ${read.historyPoint} else ${inbox.historyPoint} end`,
        lastSyncedAt: now,
        lastIngestedInternalDate: latest
          ? sql`greatest(${inbox.lastIngestedInternalDate}, ${latest.toISOString()}::timestamptz)`
          : inbox.lastIngestedInternalDate,
      })
      .where(eq(inbox.id, true));
    return { outcome: "synced", ...counts, skipped, gone, resync: read.resync };
  });

  log(syncLogLine(result));
  return result;
}

/** The changes since the stored point, or, once it has expired, recent Inbox mail and Gmail's current point. */
async function readChanges(
  adapter: InboxReader,
  row: { historyPoint: string; lastIngestedInternalDate: Date | null; connectedAt: Date },
): Promise<ChangesToIngest> {
  const changes = await adapter.listChangesSince(row.historyPoint);
  if (changes.kind === "changes") return { ...changes, resync: null };
  // Read the point first: mail arriving during the list is then read again next poll, never skipped.
  const historyPoint = await adapter.currentHistoryPoint();
  const recent = await adapter.listRecentInbox(row.lastIngestedInternalDate ?? row.connectedAt);
  return { changes: recent.changes, historyPoint, resync: { capped: recent.capped } };
}

function syncLogLine(result: Synced): string {
  const skipped = Object.entries(result.skipped)
    .filter(([, n]) => n > 0)
    .map(([reason, n]) => `${reason}=${n}`);
  return [
    "inbox sync:",
    ...(result.resync ? ["resynced"] : []),
    ...(result.resync?.capped ? ["resync_capped=1"] : []),
    `ingested=${result.ingested}`,
    `outbound=${result.outbound}`,
    `duplicate=${result.duplicate}`,
    `gone=${result.gone}`,
    `skipped=${Object.values(result.skipped).reduce((a, b) => a + b, 0)}`,
    ...skipped,
  ].join(" ");
}
