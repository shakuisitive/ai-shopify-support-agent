import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import { inbox, operators } from "../db/schema";
import { finishGmailConnect, startGmailConnect } from "./gmail-connect";
import { gmailInbox } from "./gmail-inbox";
import { googleOAuthClient } from "./google-oauth-client";
import { inboxStatus } from "./inbox-status";
import { getTicketThread, listTickets } from "./queries";
import { syncInbox } from "./sync";
import * as recorded from "./testing/gmail-responses";
import { encryptRefreshToken } from "./token-crypto";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const connectedAt = new Date("2026-12-26T09:00:00Z");
const now = new Date("2026-12-26T10:00:00Z");
const minutesAfterConnect = (n: number) => new Date(connectedAt.getTime() + n * 60_000);
const tokenKey = Buffer.alloc(32, 7);
const INBOX_ADDRESS = "support@demo-store.test";
const FIRST_POINT = 1000;
/** Gmail pages are larger; two per page makes paging show up with a handful of messages. */
const PAGE_SIZE = 2;

interface Delivered {
  id: string;
  threadId: string;
  historyId: number;
  internalDate: Date;
  /** Whether `messages.list` with `in:inbox` names it, whatever its labels say by fetch time. */
  listed: boolean;
  body: ReturnType<typeof recorded.plainMessage>;
}

/**
 * A fake Gmail mailbox behind an injected `fetch`, answering in the shapes of the recorded responses:
 * history since a point (paged, 404 once the point is too old), `messages.list` newest first (paged),
 * `messages.get`, the profile, and Google's token endpoint. Every address is a fake one.
 */
function fakeGmail() {
  const mailbox: Delivered[] = [];
  let point = FIRST_POINT;
  const state = {
    /** History points below this are too old to read after. */
    expiredBelow: 0,
    grantRevoked: false,
    failingFetches: new Set<string>(),
  };
  const calls: URL[] = [];
  let tokensIssued = 0;
  const json = (body: unknown, status = 200) => Response.json(body, { status });

  const page = <T>(items: T[], url: URL) => {
    const offset = Number(url.searchParams.get("pageToken") ?? 0);
    const next = offset + PAGE_SIZE < items.length ? String(offset + PAGE_SIZE) : undefined;
    return { items: items.slice(offset, offset + PAGE_SIZE), next };
  };

  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.href === "https://oauth2.googleapis.com/token") {
      const grant = new URLSearchParams(String(init?.body)).get("grant_type");
      if (grant === "refresh_token" && state.grantRevoked) {
        return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
      }
      tokensIssued++;
      return json({
        access_token: `fake-access-${tokensIssued}`,
        expires_in: 3599,
        token_type: "Bearer",
        ...(grant === "authorization_code" ? { refresh_token: "fake-refresh-token-2" } : {}),
      });
    }
    calls.push(url);
    // Revoking the grant also ends the access tokens it issued.
    if (state.grantRevoked) return json(recorded.unauthenticated, 401);
    const path = url.pathname.replace("/gmail/v1/users/me", "");
    if (path === "/profile") return json({ ...recorded.profile, historyId: String(point) });
    if (path === "/history") {
      const start = Number(url.searchParams.get("startHistoryId"));
      if (start < state.expiredBelow) return json(recorded.notFound, 404);
      const { items, next } = page(mailbox.filter((m) => m.historyId > start), url);
      return json({
        history: items.map((m) => ({
          id: String(m.historyId),
          messages: [{ id: m.id, threadId: m.threadId }],
          messagesAdded: [{ message: { id: m.id, threadId: m.threadId, labelIds: m.body.labelIds } }],
        })),
        ...(next ? { nextPageToken: next } : {}),
        historyId: String(point),
      });
    }
    if (path === "/messages") {
      const after = Number(/after:(\d+)/.exec(url.searchParams.get("q") ?? "")![1]);
      const matching = mailbox
        .filter((m) => m.listed && Math.floor(m.internalDate.getTime() / 1000) >= after)
        .toReversed();
      const { items, next } = page(matching, url);
      return json({ ...recorded.inboxListPage([]), messages: items.map((m) => ({ id: m.id, threadId: m.threadId })), ...(next ? { nextPageToken: next } : {}) });
    }
    const id = /^\/messages\/([^/]+)$/.exec(path)?.[1];
    if (id !== undefined) {
      if (state.failingFetches.has(id)) return new Response("backend error", { status: 500 });
      const found = mailbox.find((m) => m.id === id);
      return found ? json(found.body) : json(recorded.notFound, 404);
    }
    throw new Error(`no fake answer for ${url.pathname}`);
  }) as typeof globalThis.fetch;

  let sequence = 0;
  function deliver(input: { from: string; threadId?: string; labelIds?: string[]; listed?: boolean; at?: Date }) {
    sequence++;
    point++;
    const id = `18f00000000d${String(sequence).padStart(4, "0")}`;
    const threadId = input.threadId ?? `18f00000000e${String(sequence).padStart(4, "0")}`;
    const internalDate = input.at ?? minutesAfterConnect(sequence);
    const body = recorded.plainMessage({ id, threadId, from: input.from, labelIds: input.labelIds, internalDate });
    mailbox.push({ id, threadId, historyId: point, internalDate, listed: input.listed ?? true, body });
    return { id, threadId };
  }

  const historyStarts = () => calls.filter((c) => c.pathname.endsWith("/history")).map((c) => c.searchParams.get("startHistoryId"));
  return { fetch, deliver, state, calls, historyStarts, point: () => String(point) };
}

let gmail: ReturnType<typeof fakeGmail>;
let lines: string[];

beforeEach(async () => {
  gmail = fakeGmail();
  lines = [];
  await db()
    .insert(inbox)
    .values({
      address: INBOX_ADDRESS,
      adapter: "gmail",
      state: "connected",
      refreshTokenEncrypted: encryptRefreshToken("fake-refresh-token", tokenKey),
      historyPoint: String(FIRST_POINT),
      connectedAt,
      lastIngestedInternalDate: connectedAt,
    });
});

function adapter(resyncMaxPages = 5) {
  return gmailInbox({
    db: db(),
    settings: {
      GMAIL_CLIENT_ID: "fake-client-id",
      GMAIL_CLIENT_SECRET: "fake-client-secret",
      INBOX_TOKEN_KEY: tokenKey,
      INBOX_RESYNC_MAX_PAGES: resyncMaxPages,
    },
    fetch: gmail.fetch,
    now: () => now.getTime(),
  })!;
}

function sync(reader = adapter(), at = now) {
  return syncInbox({ db: db(), adapter: reader, now: at, bodyMaxChars: 8000, onActivity: ignoreActivity, log: (line) => lines.push(line) });
}

const inboxRow = async () => (await db().select().from(inbox))[0]!;
const customers = async () => (await listTickets({ db: db() })).map((t) => t.customerEmail).sort();
const noSkips = expect.objectContaining({ spam: 0, not_inbox: 0 });

describe("syncInbox with the Gmail adapter", () => {
  it("turns new customer mail into Tickets, across history pages, and reads on from the new point", async () => {
    const alice = gmail.deliver({ from: "Alice Morgan <alice@demo-store.test>" });
    gmail.deliver({ from: "bob@demo-store.test" });
    gmail.deliver({ from: "Alice Morgan <alice@demo-store.test>", threadId: alice.threadId });

    expect(await sync()).toEqual({
      outcome: "synced",
      ingested: 3,
      outbound: 0,
      duplicate: 0,
      skipped: noSkips,
      gone: 0,
      resync: null,
    });
    expect(await customers()).toEqual(["alice@demo-store.test", "bob@demo-store.test"]);
    expect(await inboxRow()).toMatchObject({ lastSyncedAt: now, lastIngestedInternalDate: minutesAfterConnect(3) });

    gmail.deliver({ from: "carol@demo-store.test" });
    expect(await sync()).toMatchObject({ outcome: "synced", ingested: 1 });
    expect(gmail.historyStarts()).toEqual(["1000", "1000", "1003"]);
    expect(lines).toEqual([
      "inbox sync: ingested=3 outbound=0 duplicate=0 gone=0 skipped=0",
      "inbox sync: ingested=1 outbound=0 duplicate=0 gone=0 skipped=0",
    ]);
  });

  it("leaves the point where it was when a fetch fails mid-page, so the next sync reads the mail again", async () => {
    gmail.deliver({ from: "alice@demo-store.test" });
    const failing = gmail.deliver({ from: "bob@demo-store.test" });
    gmail.deliver({ from: "carol@demo-store.test" });
    gmail.state.failingFetches.add(failing.id);

    expect(await sync()).toEqual({ outcome: "failed", kind: "transient" });
    expect(await listTickets({ db: db() })).toEqual([]);
    expect((await inboxRow()).lastSyncedAt).toBeNull();

    gmail.state.failingFetches.clear();
    expect(await sync()).toMatchObject({ outcome: "synced", ingested: 3 });
    expect(await customers()).toEqual(["alice@demo-store.test", "bob@demo-store.test", "carol@demo-store.test"]);
    expect(new Set(gmail.historyStarts())).toEqual(new Set(["1000"]));
    expect(lines[0]).toBe("inbox sync: transient_errors=1");
  });

  it("resyncs recent Inbox mail once the point has expired, without duplicates or spam, then reads from Gmail's current point", async () => {
    gmail.deliver({ from: "alice@demo-store.test" });
    await sync();
    gmail.deliver({ from: "bob@demo-store.test" });
    // `in:inbox` named it, but by the time it is fetched Gmail has it in Spam.
    gmail.deliver({ from: "spammer@demo-store.test", labelIds: ["SPAM"], listed: true });
    gmail.deliver({ from: "carol@demo-store.test" });
    gmail.state.expiredBelow = 1004;

    expect(await sync()).toEqual({
      outcome: "synced",
      ingested: 2,
      outbound: 0,
      duplicate: 1,
      skipped: expect.objectContaining({ spam: 1 }),
      gone: 0,
      resync: { capped: false },
    });
    expect(await customers()).toEqual(["alice@demo-store.test", "bob@demo-store.test", "carol@demo-store.test"]);
    const aliceTicket = (await listTickets({ db: db() })).find((t) => t.customerEmail === "alice@demo-store.test")!;
    expect((await getTicketThread({ db: db(), ticketId: aliceTicket.id }))?.messages).toHaveLength(1);
    expect(lines[1]).toBe("inbox sync: resynced ingested=2 outbound=0 duplicate=1 gone=0 skipped=1 spam=1");

    gmail.deliver({ from: "dan@demo-store.test" });
    expect(await sync()).toMatchObject({ ingested: 1, resync: null });
    expect(gmail.historyStarts().at(-1)).toBe("1004");
  });

  it("says when a resync stopped at the page limit", async () => {
    gmail.deliver({ from: "alice@demo-store.test" });
    gmail.deliver({ from: "bob@demo-store.test" });
    gmail.deliver({ from: "carol@demo-store.test" });
    gmail.state.expiredBelow = FIRST_POINT + 1;

    expect(await sync(adapter(1))).toMatchObject({ outcome: "synced", ingested: 2, resync: { capped: true } });
    // Gmail lists newest first, so the cap leaves out the oldest mail.
    expect(await customers()).toEqual(["bob@demo-store.test", "carol@demo-store.test"]);
    expect(lines).toEqual(["inbox sync: resynced resync_capped=1 ingested=2 outbound=0 duplicate=0 gone=0 skipped=0"]);
  });

  it("marks the Inbox disconnected on invalid_grant, keeps the token, and skips the next poll without calling Gmail", async () => {
    gmail.deliver({ from: "alice@demo-store.test" });
    gmail.state.grantRevoked = true;
    const reader = adapter();

    expect(await sync(reader)).toEqual({ outcome: "disconnected" });
    const row = await inboxRow();
    expect(row).toMatchObject({ state: "disconnected", disconnectedAt: now, historyPoint: "1000" });
    expect(row.refreshTokenEncrypted).not.toBeNull();
    expect(await inboxStatus({ db: db(), settings: { INBOX_ADAPTER: "gmail", INBOX_TOKEN_KEY: tokenKey } })).toMatchObject({
      kind: "disconnected",
      address: INBOX_ADDRESS,
    });

    const callsBefore = gmail.calls.length;
    expect(await sync(reader)).toEqual({ outcome: "not_connected" });
    expect(gmail.calls).toHaveLength(callsBefore);
    expect(await listTickets({ db: db() })).toEqual([]);
    expect(lines).toEqual(["inbox sync: disconnected", "inbox sync: not connected"]);
  });

  it("resumes from the stored point after the same account is reconnected", async () => {
    const reader = adapter();
    gmail.deliver({ from: "alice@demo-store.test" });
    await sync(reader);
    gmail.state.grantRevoked = true;
    // Gmail refuses the cached access token first; the refresh after it shows invalid_grant.
    expect(await sync(reader)).toEqual({ outcome: "failed", kind: "transient" });
    expect(await sync(reader)).toEqual({ outcome: "disconnected" });
    gmail.deliver({ from: "bob@demo-store.test" });

    const [operator] = await db()
      .insert(operators)
      .values({ email: "op@demo-store.test", name: "Olive Operator", passwordHash: "x" })
      .returning({ id: operators.id });
    const oauthClient = googleOAuthClient({
      clientId: "fake-client-id",
      clientSecret: "fake-client-secret",
      redirectUri: "http://localhost:3000/oauth/gmail/callback",
      fetch: gmail.fetch,
    });
    const signInSessionId = randomUUID();
    const consentUrl = new URL(await startGmailConnect({ db: db(), signInSessionId, now, oauthClient }));
    gmail.state.grantRevoked = false;
    expect(
      await finishGmailConnect({
        db: db(),
        query: { code: "fake-code", state: consentUrl.searchParams.get("state"), error: null },
        signInSessionId,
        operatorId: operator!.id,
        now,
        oauthClient,
        tokenKey,
      }),
    ).toEqual({ ok: true });

    expect(await sync(reader)).toMatchObject({ outcome: "synced", ingested: 1 });
    expect(await customers()).toEqual(["alice@demo-store.test", "bob@demo-store.test"]);
    expect(gmail.historyStarts()).toEqual(["1000", "1001", "1001"]);
    expect(await inboxRow()).toMatchObject({ state: "connected", disconnectedAt: null });
  });

  it("never stores a message twice when two syncs overlap", async () => {
    for (const from of ["alice", "bob", "carol", "dan"]) gmail.deliver({ from: `${from}@demo-store.test` });

    const results = await Promise.all([sync(adapter()), sync(adapter())]);

    const ingested = results.map((r) => (r.outcome === "synced" ? r.ingested + r.duplicate : 0));
    expect(ingested).toEqual([4, 4]);
    expect(results.reduce((n, r) => n + (r.outcome === "synced" ? r.ingested : 0), 0)).toBe(4);
    expect(await customers()).toEqual([
      "alice@demo-store.test",
      "bob@demo-store.test",
      "carol@demo-store.test",
      "dan@demo-store.test",
    ]);
    expect((await inboxRow()).historyPoint).toBe(gmail.point());
  });

  it("leaves an Inbox recorded for the local test inbox alone", async () => {
    await db().update(inbox).set({ adapter: "local", refreshTokenEncrypted: null });

    expect(await sync()).toEqual({ outcome: "not_connected" });
    expect(await inboxRow()).toMatchObject({ state: "connected", disconnectedAt: null });
    expect(gmail.calls).toEqual([]);
  });

  it("logs counts only, never an address, subject or Gmail id", async () => {
    gmail.deliver({ from: "Alice Morgan <alice@demo-store.test>" });
    await sync();
    gmail.state.expiredBelow = 2000;
    await sync();
    gmail.state.grantRevoked = true;
    await sync(adapter());

    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).not.toMatch(/@|18f0|Where is my order|fake/);
  });
});
