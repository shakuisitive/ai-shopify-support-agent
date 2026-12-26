import type { Db } from "../db/db";
import type { Env } from "../config/env";
import { inbox } from "../db/schema";
import { decryptRefreshToken } from "./token-crypto";

export type InboxStatus =
  /** The local adapter: fake mail for development, nothing to connect. */
  | { kind: "local" }
  | { kind: "connected"; address: string; connectedAt: Date; lastSyncedAt: Date | null }
  /** Never connected (all null), marked disconnected, or holding a token the key can't open. */
  | { kind: "disconnected"; address: string | null; connectedAt: Date | null; lastSyncedAt: Date | null };

const NEVER_CONNECTED: InboxStatus = { kind: "disconnected", address: null, connectedAt: null, lastSyncedAt: null };

/**
 * Whether the store Inbox can be read, for the sidebar footer and the settings page. A stored
 * token that doesn't open with `INBOX_TOKEN_KEY` (a wrong key or changed bytes) counts as
 * disconnected, so a reconnect fixes it, and the token itself never leaves this function.
 */
export async function inboxStatus(input: {
  db: Db;
  settings: Pick<Env, "INBOX_ADAPTER" | "INBOX_TOKEN_KEY">;
}): Promise<InboxStatus> {
  if (input.settings.INBOX_ADAPTER === "local") return { kind: "local" };
  const [row] = await input.db.select().from(inbox);
  if (!row || row.adapter !== "gmail") return NEVER_CONNECTED;
  const shown = { address: row.address, connectedAt: row.connectedAt, lastSyncedAt: row.lastSyncedAt };
  const key = input.settings.INBOX_TOKEN_KEY;
  const readable = row.refreshTokenEncrypted !== null && key !== undefined && decryptRefreshToken(row.refreshTokenEncrypted, key) !== null;
  if (row.state !== "connected" || !readable) return { kind: "disconnected", ...shown };
  return { kind: "connected", ...shown };
}
