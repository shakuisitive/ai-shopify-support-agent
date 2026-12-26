/** Read, send and label access to the one Inbox, and nothing else. */
export const GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify";

const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
/** Where codes and refresh tokens are traded for access tokens. */
export const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const PROFILE_ENDPOINT = "https://gmail.googleapis.com/gmail/v1/users/me/profile";

/** The Google calls connecting needs. Tests build the real one over a fake `fetch`. */
export interface GmailOAuthClient {
  /** Google's consent screen for this `state`. */
  authorizationUrl(state: string): string;
  /** Trades the code Google sent back for tokens. Never throws; failures carry no detail. */
  exchangeCode(code: string): Promise<{ ok: true; accessToken: string; refreshToken: string } | { ok: false }>;
  /** The Gmail account the access token opens: its address, and its current history point. */
  readProfile(accessToken: string): Promise<{ ok: true; address: string; historyId: string } | { ok: false }>;
}

/** The Google OAuth client over an injected `fetch`. The client secret only ever goes to the token endpoint. */
export function googleOAuthClient(input: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch: typeof fetch;
}): GmailOAuthClient {
  async function json(url: string, init: RequestInit): Promise<Record<string, unknown> | null> {
    try {
      const response = await input.fetch(url, init);
      if (!response.ok) return null;
      const body: unknown = await response.json();
      return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  return {
    authorizationUrl(state) {
      const url = new URL(AUTHORIZATION_ENDPOINT);
      url.search = new URLSearchParams({
        client_id: input.clientId,
        redirect_uri: input.redirectUri,
        response_type: "code",
        scope: GMAIL_MODIFY_SCOPE,
        access_type: "offline",
        prompt: "consent",
        state,
      }).toString();
      return url.toString();
    },

    async exchangeCode(code) {
      const body = await json(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: input.clientId,
          client_secret: input.clientSecret,
          redirect_uri: input.redirectUri,
        }).toString(),
      });
      const accessToken = body?.access_token;
      const refreshToken = body?.refresh_token;
      if (typeof accessToken !== "string" || typeof refreshToken !== "string" || refreshToken === "") return { ok: false };
      return { ok: true, accessToken, refreshToken };
    },

    async readProfile(accessToken) {
      const body = await json(PROFILE_ENDPOINT, { headers: { authorization: `Bearer ${accessToken}` } });
      const address = body?.emailAddress;
      const historyId = body?.historyId;
      if (typeof address !== "string" || (typeof historyId !== "string" && typeof historyId !== "number")) return { ok: false };
      return { ok: true, address, historyId: String(historyId) };
    },
  };
}
