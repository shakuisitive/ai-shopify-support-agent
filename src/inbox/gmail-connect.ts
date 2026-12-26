import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { Db } from "../db/db";
import { gmailOauthStates, inbox } from "../db/schema";
import { normaliseAddress } from "./adapter";
import type { GmailOAuthClient } from "./google-oauth-client";
import { encryptRefreshToken } from "./token-crypto";

/** How long a Connect Gmail click stays good for. */
export const OAUTH_STATE_LIFETIME_MS = 10 * 60_000;

function hashState(state: string): Buffer {
  return createHash("sha256").update(state, "utf8").digest();
}

/**
 * Starts a Connect Gmail click: stores the SHA-256 of a fresh 32-byte state bound to the sign-in
 * session, prunes used and expired states, and returns Google's consent URL to send the Operator to.
 */
export async function startGmailConnect(input: {
  db: Db;
  signInSessionId: string;
  now: Date;
  oauthClient: GmailOAuthClient;
}): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const expiredBefore = new Date(input.now.getTime() - OAUTH_STATE_LIFETIME_MS);
  await input.db.transaction(async (tx) => {
    await tx
      .delete(gmailOauthStates)
      .where(or(isNotNull(gmailOauthStates.usedAt), lt(gmailOauthStates.createdAt, expiredBefore)));
    await tx.insert(gmailOauthStates).values({
      stateHash: hashState(state),
      signInSessionId: input.signInSessionId,
      createdAt: input.now,
    });
  });
  return input.oauthClient.authorizationUrl(state);
}

/** What Google put on the callback URL. */
export interface ConnectQuery {
  code: string | null;
  state: string | null;
  /** Set by Google instead of `code`, e.g. `access_denied` when the Operator cancels. */
  error: string | null;
}

export type ConnectFailure =
  /** The Operator cancelled on Google's consent screen. */
  | "cancelled"
  /** Unknown, already used, or started by another sign-in session. */
  | "invalid_state"
  /** Started more than 10 minutes ago. */
  | "expired_state"
  /** A Google account other than the Inbox already stored. */
  | "different_account"
  /** Google refused or couldn't be reached. */
  | "google_error";

export type ConnectResult = { ok: true } | { ok: false; reason: ConnectFailure };

/**
 * Finishes a Connect Gmail click on Google's callback. Checks the state is one this sign-in
 * session started less than 10 minutes ago and never used, and consumes it. Then exchanges the
 * code, reads the Gmail account's address, and in one transaction stores the encrypted refresh token, the
 * address and Gmail's current history point, so only mail after this moment is ingested.
 * Reconnecting the same account keeps the stored history point, so mail that arrived while it was
 * down is still read. Every failure stores nothing.
 */
export async function finishGmailConnect(input: {
  db: Db;
  query: ConnectQuery;
  signInSessionId: string;
  operatorId: string;
  now: Date;
  oauthClient: GmailOAuthClient;
  tokenKey: Buffer;
}): Promise<ConnectResult> {
  const { db, query, now } = input;
  if (query.error !== null) return { ok: false, reason: "cancelled" };
  if (!query.state) return { ok: false, reason: "invalid_state" };

  const stateHash = hashState(query.state);
  const [stored] = await db.select().from(gmailOauthStates).where(eq(gmailOauthStates.stateHash, stateHash));
  // Another session's state is left alone, so a stranger's link can't spend it.
  if (!stored || stored.usedAt !== null || stored.signInSessionId !== input.signInSessionId) {
    return { ok: false, reason: "invalid_state" };
  }
  if (now.getTime() - stored.createdAt.getTime() > OAUTH_STATE_LIFETIME_MS) return { ok: false, reason: "expired_state" };
  const consumed = await db
    .update(gmailOauthStates)
    .set({ usedAt: now })
    .where(and(eq(gmailOauthStates.id, stored.id), isNull(gmailOauthStates.usedAt)))
    .returning({ id: gmailOauthStates.id });
  // A second tab racing the same callback loses here.
  if (consumed.length === 0) return { ok: false, reason: "invalid_state" };

  if (!query.code) return { ok: false, reason: "google_error" };
  const tokens = await input.oauthClient.exchangeCode(query.code);
  if (!tokens.ok) return { ok: false, reason: "google_error" };
  const profile = await input.oauthClient.readProfile(tokens.accessToken);
  if (!profile.ok) return { ok: false, reason: "google_error" };
  const address = normaliseAddress(profile.address);

  return db.transaction(async (tx): Promise<ConnectResult> => {
    const [current] = await tx.select().from(inbox).for("update");
    const reconnecting = current?.adapter === "gmail";
    if (reconnecting && current.address !== address) return { ok: false, reason: "different_account" };

    const connection = {
      address,
      adapter: "gmail" as const,
      state: "connected" as const,
      refreshTokenEncrypted: encryptRefreshToken(tokens.refreshToken, input.tokenKey),
      connectedAt: now,
      connectedByOperatorId: input.operatorId,
      disconnectedAt: null,
    };
    // A new connection starts from now; a local test inbox it replaces leaves nothing behind.
    const fresh = { historyPoint: profile.historyId, lastSyncedAt: null, lastIngestedInternalDate: now };
    const values = reconnecting ? connection : { ...connection, ...fresh };
    await tx.insert(inbox).values({ ...connection, ...fresh }).onConflictDoUpdate({ target: inbox.id, set: values });
    return { ok: true };
  });
}
