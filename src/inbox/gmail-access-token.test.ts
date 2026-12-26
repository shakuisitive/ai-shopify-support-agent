import { describe, expect, it } from "vitest";
import { gmailAccessTokens } from "./gmail-access-token";

const FAKE_REFRESH_TOKEN = "fake-refresh-token-1";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Google's refresh answer, written from its documented shape with a made-up token. */
const refreshed = (accessToken: string, expiresIn = 3599) =>
  json({ access_token: accessToken, expires_in: expiresIn, scope: "https://www.googleapis.com/auth/gmail.modify", token_type: "Bearer" });
/** What Google answers once the Operator revokes access or the refresh token expires. */
const invalidGrant = () => json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);

type Step = Response | Error;

function harness(steps: Step[], options: { refreshToken?: string | null } = {}) {
  const clock = { t: Date.parse("2026-12-25T10:00:00Z") };
  const requests: { url: string; body: URLSearchParams }[] = [];
  let tokenReads = 0;
  const tokens = gmailAccessTokens({
    clientId: "fake-client-id",
    clientSecret: "fake-client-secret",
    loadRefreshToken: async () => {
      tokenReads++;
      return options.refreshToken === undefined ? FAKE_REFRESH_TOKEN : options.refreshToken;
    },
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: new URLSearchParams(String(init?.body)) });
      const step = steps.shift();
      if (!step) throw new Error("unexpected request");
      if (step instanceof Error) throw step;
      return step;
    }) as typeof fetch,
    now: () => clock.t,
  });
  return { tokens, requests, clock, tokenReads: () => tokenReads };
}

describe("Gmail access tokens", () => {
  it("refreshes from the stored refresh token at Google's token endpoint", async () => {
    const h = harness([refreshed("fake-access-1")]);

    expect(await h.tokens.get()).toEqual({ ok: true, accessToken: "fake-access-1" });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(h.requests[0]!.body)).toEqual({
      grant_type: "refresh_token",
      refresh_token: FAKE_REFRESH_TOKEN,
      client_id: "fake-client-id",
      client_secret: "fake-client-secret",
    });
  });

  it("reuses the access token until shortly before it expires, then refreshes", async () => {
    const h = harness([refreshed("fake-access-1", 3600), refreshed("fake-access-2", 3600)]);

    await h.tokens.get();
    h.clock.t += 58 * 60_000;
    expect(await h.tokens.get()).toEqual({ ok: true, accessToken: "fake-access-1" });
    expect(h.requests).toHaveLength(1);

    h.clock.t += 60_000;
    expect(await h.tokens.get()).toEqual({ ok: true, accessToken: "fake-access-2" });
    expect(h.requests).toHaveLength(2);
  });

  it("shares one refresh between calls made at the same time", async () => {
    const h = harness([refreshed("fake-access-1")]);

    const [a, b] = await Promise.all([h.tokens.get(), h.tokens.get()]);

    expect(a).toEqual(b);
    expect(h.requests).toHaveLength(1);
  });

  it("refreshes again after the cached token is dropped", async () => {
    const h = harness([refreshed("fake-access-1"), refreshed("fake-access-2")]);

    await h.tokens.get();
    h.tokens.drop();

    expect(await h.tokens.get()).toEqual({ ok: true, accessToken: "fake-access-2" });
  });

  it("reports invalid_grant as disconnected", async () => {
    const h = harness([invalidGrant()]);

    expect(await h.tokens.get()).toEqual({ ok: false, kind: "disconnected" });
  });

  it("reports a stored token that can't be read as disconnected, without calling Google", async () => {
    const h = harness([], { refreshToken: null });

    expect(await h.tokens.get()).toEqual({ ok: false, kind: "disconnected" });
    expect(h.requests).toEqual([]);
  });

  it.each([
    ["a network error", new TypeError("fetch failed")],
    ["a timeout", Object.assign(new Error("timed out"), { name: "TimeoutError" })],
    ["a 500", new Response("oops", { status: 500 })],
    ["a 503", new Response("unavailable", { status: 503 })],
    ["a 429", json({ error: "rate_limit_exceeded" }, 429)],
  ])("reports %s as transient, and tries again on the next call", async (_case, step) => {
    const h = harness([step, refreshed("fake-access-1")]);

    expect(await h.tokens.get()).toEqual({ ok: false, kind: "transient" });
    expect(await h.tokens.get()).toEqual({ ok: true, accessToken: "fake-access-1" });
  });

  it.each([
    ["a refused client", json({ error: "invalid_client" }, 401)],
    ["an answer with no access token", json({ token_type: "Bearer" })],
  ])("reports %s as unexpected", async (_case, step) => {
    const h = harness([step]);

    expect(await h.tokens.get()).toEqual({ ok: false, kind: "unexpected" });
  });

  it("never puts a token in a result", async () => {
    const h = harness([invalidGrant()]);

    expect(JSON.stringify(await h.tokens.get())).not.toContain(FAKE_REFRESH_TOKEN);
  });
});
