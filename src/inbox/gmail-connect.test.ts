import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import { inbox, operators } from "../db/schema";
import { finishGmailConnect, startGmailConnect, type ConnectQuery } from "./gmail-connect";
import { googleOAuthClient } from "./google-oauth-client";
import { inboxStatus } from "./inbox-status";
import { decryptRefreshToken } from "./token-crypto";

const db = useTestDb();
const now = new Date("2026-12-26T10:00:00Z");
const tokenKey = Buffer.alloc(32, 1);
const settings = {
  clientId: "fake-client-id.apps.example.test",
  clientSecret: "fake-client-secret",
  redirectUri: "http://localhost:3000/oauth/gmail/callback",
};

/**
 * Stands in for Google's token endpoint and Gmail's profile call, answering with the shapes their
 * docs give. Records each request so tests can check what was sent.
 */
function fakeGoogle(options: {
  address?: string;
  historyId?: string;
  tokenStatus?: number;
  refreshToken?: string | null;
  profileStatus?: number;
} = {}) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    requests.push({ url, init });
    if (url === "https://oauth2.googleapis.com/token") {
      if ((options.tokenStatus ?? 200) !== 200) {
        return Response.json({ error: "invalid_grant", error_description: "Bad Request" }, { status: options.tokenStatus });
      }
      return Response.json({
        access_token: "fake-access-token",
        expires_in: 3599,
        ...(options.refreshToken === null ? {} : { refresh_token: options.refreshToken ?? "fake-refresh-token" }),
        scope: "https://www.googleapis.com/auth/gmail.modify",
        token_type: "Bearer",
      });
    }
    if (url === "https://gmail.googleapis.com/gmail/v1/users/me/profile") {
      if ((options.profileStatus ?? 200) !== 200) {
        return Response.json({ error: { code: options.profileStatus, message: "Request failed" } }, { status: options.profileStatus });
      }
      return Response.json({
        emailAddress: options.address ?? "me@demo-store.test",
        messagesTotal: 12,
        threadsTotal: 9,
        historyId: options.historyId ?? "4242",
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { requests, client: googleOAuthClient({ ...settings, fetch }) };
}

let operatorId: string;
const signInSessionId = randomUUID();

beforeEach(async () => {
  const [row] = await db()
    .insert(operators)
    .values({ email: "op@demo-store.test", name: "Olive Operator", passwordHash: "x" })
    .returning({ id: operators.id });
  operatorId = row!.id;
});

async function start(at = now, session = signInSessionId, google = fakeGoogle()) {
  const url = new URL(await startGmailConnect({ db: db(), signInSessionId: session, now: at, oauthClient: google.client }));
  return url.searchParams.get("state")!;
}

function finish(query: ConnectQuery, options: { at?: Date; session?: string; google?: ReturnType<typeof fakeGoogle> } = {}) {
  return finishGmailConnect({
    db: db(),
    query,
    signInSessionId: options.session ?? signInSessionId,
    operatorId,
    now: options.at ?? now,
    oauthClient: (options.google ?? fakeGoogle()).client,
    tokenKey,
  });
}

const status = () => inboxStatus({ db: db(), settings: { INBOX_ADAPTER: "gmail", INBOX_TOKEN_KEY: tokenKey } });

describe("startGmailConnect", () => {
  it("sends the Operator to Google asking for offline gmail.modify access only, with a fresh state", async () => {
    const url = new URL(await startGmailConnect({ db: db(), signInSessionId, now, oauthClient: fakeGoogle().client }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe(settings.clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(settings.redirectUri);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.modify");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.toString()).not.toContain(settings.clientSecret);
    // 32 random bytes.
    expect(Buffer.from(url.searchParams.get("state")!, "base64url")).toHaveLength(32);
    expect(await start()).not.toBe(url.searchParams.get("state"));
  });
});

describe("finishGmailConnect", () => {
  it("stores the encrypted token, the Inbox address and Gmail's current history point", async () => {
    const google = fakeGoogle({ address: "Me@Demo-Store.test", historyId: "4242" });
    const state = await start();

    expect(await finish({ code: "fake-code", state, error: null }, { google })).toEqual({ ok: true });

    const [row] = await db().select().from(inbox);
    expect(row).toMatchObject({
      address: "me@demo-store.test",
      adapter: "gmail",
      state: "connected",
      historyPoint: "4242",
      connectedAt: now,
      connectedByOperatorId: operatorId,
      disconnectedAt: null,
    });
    expect(row!.refreshTokenEncrypted!.toString("latin1")).not.toContain("fake-refresh-token");
    expect(decryptRefreshToken(row!.refreshTokenEncrypted!, tokenKey)).toBe("fake-refresh-token");
    expect(await status()).toEqual({
      kind: "connected",
      address: "me@demo-store.test",
      connectedAt: now,
      lastSyncedAt: null,
    });
  });

  it("exchanges the code with the client values and the redirect URI from settings", async () => {
    const google = fakeGoogle();
    await finish({ code: "fake-code", state: await start(), error: null }, { google });

    const tokenCall = google.requests.find((r) => r.url === "https://oauth2.googleapis.com/token")!;
    expect(tokenCall.init?.method).toBe("POST");
    const body = new URLSearchParams(String(tokenCall.init?.body));
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: "fake-code",
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
      redirect_uri: settings.redirectUri,
    });
    const profileCall = google.requests.find((r) => r.url.endsWith("/users/me/profile"))!;
    expect(new Headers(profileCall.init?.headers).get("authorization")).toBe("Bearer fake-access-token");
  });

  it("refuses a state that is older than 10 minutes, and stores nothing", async () => {
    const state = await start();
    const google = fakeGoogle();
    const result = await finish({ code: "fake-code", state, error: null }, { at: new Date(now.getTime() + 10 * 60_000 + 1), google });
    expect(result).toEqual({ ok: false, reason: "expired_state" });
    expect(google.requests).toEqual([]);
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it("accepts a state just inside 10 minutes", async () => {
    const state = await start();
    expect(await finish({ code: "fake-code", state, error: null }, { at: new Date(now.getTime() + 10 * 60_000 - 1) })).toEqual({ ok: true });
  });

  it("refuses a state used before, and stores nothing the second time", async () => {
    const state = await start();
    await finish({ code: "fake-code", state, error: null });
    await db().delete(inbox);

    const google = fakeGoogle();
    expect(await finish({ code: "fake-code", state, error: null }, { google })).toEqual({ ok: false, reason: "invalid_state" });
    expect(google.requests).toEqual([]);
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it("refuses a state started by another sign-in session, and leaves it for the session that started it", async () => {
    const state = await start(now, randomUUID());
    const google = fakeGoogle();
    expect(await finish({ code: "fake-code", state, error: null }, { google })).toEqual({ ok: false, reason: "invalid_state" });
    expect(google.requests).toEqual([]);
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it("refuses a state it never issued, or none at all", async () => {
    await start();
    expect(await finish({ code: "fake-code", state: "made-up-state", error: null })).toEqual({ ok: false, reason: "invalid_state" });
    expect(await finish({ code: "fake-code", state: null, error: null })).toEqual({ ok: false, reason: "invalid_state" });
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it("returns cancelled when the Operator cancels on Google's consent screen, and stores nothing", async () => {
    const state = await start();
    const google = fakeGoogle();
    expect(await finish({ code: null, state, error: "access_denied" }, { google })).toEqual({ ok: false, reason: "cancelled" });
    expect(google.requests).toEqual([]);
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it("refuses a Google account other than the Inbox already stored, and keeps the stored one", async () => {
    await finish({ code: "fake-code", state: await start(), error: null });
    const [before] = await db().select().from(inbox);

    const other = fakeGoogle({ address: "someone-else@demo-store.test", historyId: "9999" });
    const later = new Date(now.getTime() + 60_000);
    const result = await finish({ code: "fake-code", state: await start(later), error: null }, { at: later, google: other });

    expect(result).toEqual({ ok: false, reason: "different_account" });
    expect(await db().select().from(inbox)).toEqual([before]);
  });

  it("on reconnecting the same account, stores the new token and keeps the stored history point", async () => {
    await finish({ code: "fake-code", state: await start(), error: null });
    await db().update(inbox).set({ state: "disconnected", disconnectedAt: now, historyPoint: "5000" });

    const later = new Date(now.getTime() + 3_600_000);
    const google = fakeGoogle({ historyId: "9999", refreshToken: "fake-refresh-token-2" });
    expect(await finish({ code: "fake-code", state: await start(later), error: null }, { at: later, google })).toEqual({ ok: true });

    const [row] = await db().select().from(inbox);
    expect(row).toMatchObject({ state: "connected", historyPoint: "5000", connectedAt: later, disconnectedAt: null });
    expect(decryptRefreshToken(row!.refreshTokenEncrypted!, tokenKey)).toBe("fake-refresh-token-2");
  });

  it("replaces a local test inbox recorded in the same database", async () => {
    await db().insert(inbox).values({
      address: "support@demo-store.test",
      adapter: "local",
      state: "connected",
      historyPoint: "17",
      connectedAt: now,
    });
    expect(await finish({ code: "fake-code", state: await start(), error: null })).toEqual({ ok: true });
    const [row] = await db().select().from(inbox);
    expect(row).toMatchObject({ address: "me@demo-store.test", adapter: "gmail", historyPoint: "4242" });
  });

  it.each([
    ["the code exchange fails", { tokenStatus: 400 }],
    ["Google returns no refresh token", { refreshToken: null }],
    ["the profile read fails", { profileStatus: 500 }],
  ])("returns a Google error and stores nothing when %s", async (_name, options) => {
    const result = await finish({ code: "fake-code", state: await start(), error: null }, { google: fakeGoogle(options) });
    expect(result).toEqual({ ok: false, reason: "google_error" });
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it("returns a Google error when Google can't be reached", async () => {
    const unreachable = googleOAuthClient({
      ...settings,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const state = await start();
    const result = await finishGmailConnect({
      db: db(),
      query: { code: "fake-code", state, error: null },
      signInSessionId,
      operatorId,
      now,
      oauthClient: unreachable,
      tokenKey,
    });
    expect(result).toEqual({ ok: false, reason: "google_error" });
  });

  it("prunes states older than their lifetime on the next connect", async () => {
    const stale = await start();
    const later = new Date(now.getTime() + 11 * 60_000);
    await start(later);
    // Same answer as expired either way; pruning keeps the table from growing with abandoned clicks.
    expect(await finish({ code: "fake-code", state: stale, error: null }, { at: later })).toEqual({ ok: false, reason: "invalid_state" });
  });
});

describe("inboxStatus", () => {
  it("says local test inbox for the local adapter, whatever is stored", async () => {
    expect(await inboxStatus({ db: db(), settings: { INBOX_ADAPTER: "local", INBOX_TOKEN_KEY: undefined } })).toEqual({ kind: "local" });
  });

  it("is disconnected before any Gmail connection", async () => {
    expect(await status()).toEqual({ kind: "disconnected", address: null, connectedAt: null, lastSyncedAt: null });
  });

  it("is disconnected once the Inbox is marked so", async () => {
    await finish({ code: "fake-code", state: await start(), error: null });
    await db().update(inbox).set({ state: "disconnected", disconnectedAt: now });
    expect(await status()).toMatchObject({ kind: "disconnected", address: "me@demo-store.test" });
  });

  it("fails closed to disconnected when the stored token doesn't open with the key", async () => {
    await finish({ code: "fake-code", state: await start(), error: null });
    const wrongKey = await inboxStatus({ db: db(), settings: { INBOX_ADAPTER: "gmail", INBOX_TOKEN_KEY: Buffer.alloc(32, 2) } });
    expect(wrongKey).toMatchObject({ kind: "disconnected", address: "me@demo-store.test" });
    expect(JSON.stringify(wrongKey)).not.toContain("fake-refresh-token");

    const [row] = await db().select().from(inbox);
    const tampered = Buffer.from(row!.refreshTokenEncrypted!);
    tampered[tampered.length - 1]! ^= 0x01;
    await db().update(inbox).set({ refreshTokenEncrypted: tampered });
    expect(await status()).toMatchObject({ kind: "disconnected" });
  });

  it("is disconnected when a local test inbox is stored but the Gmail adapter is set", async () => {
    await db().insert(inbox).values({
      address: "support@demo-store.test",
      adapter: "local",
      state: "connected",
      historyPoint: "0",
      connectedAt: now,
    });
    expect(await status()).toEqual({ kind: "disconnected", address: null, connectedAt: null, lastSyncedAt: null });
  });
});

describe("what a connect writes never holds a secret", () => {
  it("keeps the refresh token, access token and client secret out of every result", async () => {
    const outcomes = [
      await finish({ code: "fake-code", state: await start(), error: null }),
      await finish({ code: "fake-code", state: "made-up", error: null }),
      await finish({ code: "fake-code", state: await start(), error: null }, { google: fakeGoogle({ address: "other@demo-store.test" }) }),
      await status(),
    ];
    const text = JSON.stringify(outcomes);
    for (const secret of ["fake-refresh-token", "fake-access-token", settings.clientSecret]) {
      expect(text).not.toContain(secret);
    }
  });
});
