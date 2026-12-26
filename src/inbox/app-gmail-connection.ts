import type { Env } from "../config/env";
import { googleOAuthClient, type GmailOAuthClient } from "./google-oauth-client";

/**
 * The Google OAuth client and token key from settings, or null with the local adapter, which
 * has nothing to connect. The env loader already requires every Gmail setting for the Gmail adapter;
 * the check here only narrows their optional types.
 */
export function appGmailConnection(env: Env): { oauthClient: GmailOAuthClient; tokenKey: Buffer } | null {
  if (env.INBOX_ADAPTER !== "gmail") return null;
  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI, INBOX_TOKEN_KEY } = env;
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REDIRECT_URI || !INBOX_TOKEN_KEY) return null;
  return {
    oauthClient: googleOAuthClient({
      clientId: GMAIL_CLIENT_ID,
      clientSecret: GMAIL_CLIENT_SECRET,
      redirectUri: GMAIL_REDIRECT_URI,
      fetch: globalThis.fetch,
    }),
    tokenKey: INBOX_TOKEN_KEY,
  };
}
