import type { Env } from "../config/env";
import type { Db } from "../db/db";
import { inbox } from "../db/schema";
import type { InboxAdapter } from "./adapter";
import { gmailAccessTokens } from "./gmail-access-token";
import { gmailInboxAdapter } from "./gmail-adapter";
import { isInboxConnected, markInboxDisconnected } from "./inbox-connection";
import { decryptRefreshToken } from "./token-crypto";

export type GmailInboxSettings = Pick<
  Env,
  "GMAIL_CLIENT_ID" | "GMAIL_CLIENT_SECRET" | "INBOX_TOKEN_KEY" | "INBOX_RESYNC_MAX_PAGES"
>;

/**
 * The connected Gmail Inbox, read with the refresh token stored on the Inbox row. Returns null when
 * the client values or the token key aren't set. The stored token is read and decrypted on each
 * refresh, so a reconnect takes effect without a restart; one the key can't open, or a missing
 * Gmail Inbox row, reads as disconnected.
 */
export function gmailInbox(input: {
  db: Db;
  settings: GmailInboxSettings;
  fetch: typeof fetch;
  now: () => number;
}): InboxAdapter | null {
  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, INBOX_TOKEN_KEY, INBOX_RESYNC_MAX_PAGES } = input.settings;
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !INBOX_TOKEN_KEY) return null;
  const tokens = gmailAccessTokens({
    clientId: GMAIL_CLIENT_ID,
    clientSecret: GMAIL_CLIENT_SECRET,
    loadRefreshToken: async () => {
      const [row] = await input.db
        .select({ adapter: inbox.adapter, refreshTokenEncrypted: inbox.refreshTokenEncrypted })
        .from(inbox);
      if (row?.adapter !== "gmail" || row.refreshTokenEncrypted === null) return null;
      return decryptRefreshToken(row.refreshTokenEncrypted, INBOX_TOKEN_KEY);
    },
    fetch: input.fetch,
    now: input.now,
  });
  return gmailInboxAdapter({
    fetch: input.fetch,
    tokens,
    resyncMaxPages: INBOX_RESYNC_MAX_PAGES,
    connection: {
      isConnected: () => isInboxConnected(input.db, "gmail"),
      markDisconnected: () => markInboxDisconnected(input.db, new Date(input.now())),
    },
  });
}
