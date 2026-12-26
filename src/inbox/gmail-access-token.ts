import type { InboxFailureKind } from "./adapter";
import { TOKEN_ENDPOINT } from "./google-oauth-client";

/** A cached access token is replaced this long before Google says it expires. */
const EXPIRY_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

export type AccessTokenResult = { ok: true; accessToken: string } | { ok: false; kind: InboxFailureKind };

export interface GmailAccessTokens {
  /**
   * A live access token, refreshed when the cached one is close to expiry. Google's answers and
   * network failures come back as results; only an error reading the stored token is thrown.
   */
  get(): Promise<AccessTokenResult>;
  /** Forgets the cached token, for when Gmail refused it before it was due to expire. */
  drop(): void;
}

/**
 * Access tokens for the Gmail API, refreshed from the stored refresh token. `loadRefreshToken`
 * returns null when the stored token can't be read, which counts as disconnected. Google's
 * `invalid_grant` (revoked or expired grant) is disconnected; network errors, timeouts, 5xx and 429
 * are transient. Results never carry a token's value other than the access token itself.
 */
export function gmailAccessTokens(input: {
  clientId: string;
  clientSecret: string;
  loadRefreshToken: () => Promise<string | null>;
  fetch: typeof fetch;
  now: () => number;
}): GmailAccessTokens {
  let cached: { accessToken: string; refreshAt: number } | null = null;
  let inFlight: Promise<AccessTokenResult> | null = null;

  async function refresh(): Promise<AccessTokenResult> {
    const refreshToken = await input.loadRefreshToken();
    if (refreshToken === null) return { ok: false, kind: "disconnected" };
    let response: Response;
    try {
      response = await input.fetch(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: input.clientId,
          client_secret: input.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, kind: "transient" };
    }
    if (response.status === 429 || response.status >= 500) return { ok: false, kind: "transient" };
    const body = await response.json().catch(() => null);
    const field = (name: string): unknown =>
      typeof body === "object" && body !== null ? (body as Record<string, unknown>)[name] : undefined;
    if (!response.ok) return { ok: false, kind: field("error") === "invalid_grant" ? "disconnected" : "unexpected" };
    const accessToken = field("access_token");
    const expiresIn = field("expires_in");
    if (typeof accessToken !== "string" || accessToken === "" || typeof expiresIn !== "number") {
      return { ok: false, kind: "unexpected" };
    }
    cached = { accessToken, refreshAt: input.now() + expiresIn * 1000 - EXPIRY_MARGIN_MS };
    return { ok: true, accessToken };
  }

  return {
    async get() {
      if (cached && input.now() < cached.refreshAt) return { ok: true, accessToken: cached.accessToken };
      inFlight ??= refresh().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    drop() {
      cached = null;
    },
  };
}
