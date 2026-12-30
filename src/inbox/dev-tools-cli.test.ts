import { describe, expect, it } from "vitest";
import { createActions } from "../approval/actions";
import { useTestDb } from "../db/testing/test-db";
import { actions, auditEntries, inbox, messages, modelCalls, runs, tickets } from "../db/schema";
import { classifyCall, recordFailedRun } from "../ledger/testing/failed-run";
import { buildSendReply, serialisePayload } from "../store/actions";
import { runTicketsFixtures, runTicketsReset, type DevToolsCliSettings } from "./dev-tools-cli";
import { gmailInbox } from "./gmail-inbox";
import { localInboxAdapter } from "./local-adapter";
import { listTickets } from "./queries";
import * as recorded from "./testing/gmail-responses";
import { encryptRefreshToken } from "./token-crypto";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const now = new Date("2026-12-25T15:00:00Z");
const later = new Date("2026-12-25T18:00:00Z");
/** A made-up base, standing in for the real one in `.env`. */
const FAKE_BASE = "demo.base";

const settings: DevToolsCliSettings = {
  DEV_TOOLS: true,
  NODE_ENV: "development",
  INBOX_ADAPTER: "local",
  LOCAL_INBOX_ADDRESS: "support@demo-store.test",
  INBOX_BODY_MAX_CHARS: 8000,
  INBOX_RESYNC_MAX_PAGES: 5,
  SEED_CUSTOMER_EMAIL_BASE: FAKE_BASE,
};

function capture() {
  let text = "";
  return { stream: { write: (chunk: string) => (text += chunk) }, text: () => text };
}

async function fixtures(args: string[] = [], overrides: Partial<DevToolsCliSettings> = {}) {
  const out = capture();
  const err = capture();
  const code = await runTicketsFixtures({
    args,
    db: db(),
    now,
    settings: { ...settings, ...overrides },
    out: out.stream,
    err: err.stream,
    onActivity: ignoreActivity,
  });
  return { code, out: out.text(), err: err.text() };
}

async function reset(
  overrides: Partial<DevToolsCliSettings> = {},
  adapterFor: Parameters<typeof runTicketsReset>[0]["adapterFor"] = (kind) =>
    kind === "local" ? localInboxAdapter({ db: db(), address: settings.LOCAL_INBOX_ADDRESS }) : null,
  args: string[] = [],
) {
  const out = capture();
  const err = capture();
  const code = await runTicketsReset({
    args,
    db: db(),
    now: later,
    settings: { ...settings, ...overrides },
    adapterFor,
    out: out.stream,
    err: err.stream,
  });
  return { code, out: out.text(), err: err.text() };
}

describe("tickets:fixtures", () => {
  it("loads the fixtures and prints only counts and the new Ticket ids", async () => {
    const { code, out, err } = await fixtures();

    expect(code).toBe(0);
    expect(err).toBe("");
    const ids = (await listTickets({ db: db() })).map((t) => t.id);
    expect(ids).toHaveLength(9);
    for (const id of ids) expect(out).toContain(id);
    expect(out).toContain("9 threads");
    expect(out).toContain("22 Messages");
    expect(out).not.toContain("@");
  });

  it("builds the seeded orders' addresses only with --match-seeded-orders, and never prints them", async () => {
    const { code, out } = await fixtures(["--match-seeded-orders"]);

    expect(code).toBe(0);
    expect((await listTickets({ db: db() })).every((t) => t.customerEmail.startsWith(`${FAKE_BASE}+`))).toBe(true);
    expect(out).not.toContain("@");
    expect(out).not.toContain(FAKE_BASE);
  });

  it.each([
    ["missing", undefined],
    ["not a Gmail local part", "fake+base"],
  ])("with --match-seeded-orders and the base %s, fails with one line naming only the variable", async (_case, base) => {
    const { code, out, err } = await fixtures(["--match-seeded-orders"], { SEED_CUSTOMER_EMAIL_BASE: base });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toMatch(/^[^\n]*SEED_CUSTOMER_EMAIL_BASE[^\n]*\n$/);
    expect(err).not.toContain("fake+base");
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it.each([
    ["without DEV_TOOLS", { DEV_TOOLS: false }, /DEV_TOOLS=true/],
    ["in production", { NODE_ENV: "production" }, /production/],
    ["without the local adapter", { INBOX_ADAPTER: "gmail" as const }, /INBOX_ADAPTER=local/],
  ])("refuses %s with one line and stores nothing", async (_case, override, message) => {
    const { code, err } = await fixtures([], override);

    expect(code).toBe(1);
    expect(err).toMatch(message);
    expect(err.trim().split("\n")).toHaveLength(1);
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("refuses when a Gmail Inbox is recorded", async () => {
    await fixtures();
    await db().update(inbox).set({ adapter: "gmail" });

    const { code, err } = await fixtures();

    expect(code).toBe(1);
    expect(err).toMatch(/Gmail Inbox/);
    expect(await listTickets({ db: db() })).toHaveLength(9);
  });

  it("refuses an argument it doesn't know, with the usage", async () => {
    const { code, err } = await fixtures(["--match-seeded"]);

    expect(code).toBe(1);
    expect(err).toMatch(/^usage: npm run tickets:fixtures/);
    expect(await listTickets({ db: db() })).toEqual([]);
  });
});

describe("tickets:reset", () => {
  it("deletes the Ticket data, keeps the Inbox and moves its point, printing the counts", async () => {
    await fixtures();

    const { code, out, err } = await reset();

    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("9 Tickets");
    expect(out).toContain("22 Messages");
    expect(await listTickets({ db: db() })).toEqual([]);
    expect((await db().select().from(inbox))[0]).toMatchObject({ adapter: "local", lastIngestedInternalDate: later });
  });

  it("works with the Gmail adapter, using the recorded Inbox's adapter for the point", async () => {
    await fixtures();
    await db().update(inbox).set({ adapter: "gmail" });
    const asked: string[] = [];

    const { code } = await reset({ INBOX_ADAPTER: "gmail" }, (kind) => {
      asked.push(kind);
      return { currentHistoryPoint: async () => "98765" };
    });

    expect(code).toBe(0);
    expect(asked).toEqual(["gmail"]);
    expect(await listTickets({ db: db() })).toEqual([]);
    expect((await db().select().from(inbox))[0]).toMatchObject({ adapter: "gmail", historyPoint: "98765" });
  });

  describe("on a connected Gmail Inbox", () => {
    const tokenKey = Buffer.alloc(32, 9);
    const gmailSettings = {
      GMAIL_CLIENT_ID: "fake-client.apps.googleusercontent.com",
      GMAIL_CLIENT_SECRET: "fake-client-secret",
      INBOX_TOKEN_KEY: tokenKey,
      INBOX_RESYNC_MAX_PAGES: 5,
    };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

    /** A fake Google: the token endpoint answers `tokenAnswer`, the profile is the recorded one. */
    function fakeGoogle(tokenAnswer: () => Response | Error) {
      const refreshTokensSent: (string | null)[] = [];
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://oauth2.googleapis.com/token") {
          refreshTokensSent.push(new URLSearchParams(String(init?.body)).get("refresh_token"));
          const answer = tokenAnswer();
          if (answer instanceof Error) throw answer;
          return answer;
        }
        if (url === "https://gmail.googleapis.com/gmail/v1/users/me/profile") return json(recorded.profile);
        throw new Error("unexpected request");
      }) as typeof globalThis.fetch;
      return { fetch, refreshTokensSent };
    }

    async function recordGmailInbox() {
      await fixtures();
      await db()
        .update(inbox)
        .set({ adapter: "gmail", refreshTokenEncrypted: encryptRefreshToken("fake-refresh-token", tokenKey) });
    }

    const resetWith = (fetch: typeof globalThis.fetch, settings: Parameters<typeof gmailInbox>[0]["settings"] = gmailSettings) =>
      reset({ INBOX_ADAPTER: "gmail" }, (kind) =>
        kind === "gmail" ? gmailInbox({ db: db(), settings, fetch, now: () => later.getTime() }) : null,
      );

    it("moves the point to Gmail's current one, read with the stored refresh token", async () => {
      await recordGmailInbox();
      const google = fakeGoogle(() => json({ access_token: "fake-access", expires_in: 3599, token_type: "Bearer" }));

      const { code, err } = await resetWith(google.fetch);

      expect(err).toBe("");
      expect(code).toBe(0);
      expect(google.refreshTokensSent).toEqual(["fake-refresh-token"]);
      expect(await listTickets({ db: db() })).toEqual([]);
      expect((await db().select().from(inbox))[0]).toMatchObject({ adapter: "gmail", historyPoint: "500300" });
    });

    it.each([
      ["Google reports the grant revoked", () => json({ error: "invalid_grant" }, 400), /Reconnect Gmail/],
      ["Google can't be reached", () => new TypeError("fetch failed"), /try again/i],
    ])("deletes nothing, with one line, when %s", async (_case, answer, message) => {
      await recordGmailInbox();

      const { code, err } = await resetWith(fakeGoogle(answer).fetch);

      expect(code).toBe(1);
      expect(err).toMatch(message);
      expect(err.trim().split("\n")).toHaveLength(1);
      expect(await listTickets({ db: db() })).toHaveLength(9);
    });

    it("deletes nothing when the Gmail settings aren't set, naming them", async () => {
      await recordGmailInbox();
      const google = fakeGoogle(() => new Error("never called"));

      const { code, err } = await resetWith(google.fetch, { ...gmailSettings, INBOX_TOKEN_KEY: undefined });

      expect(code).toBe(1);
      expect(err).toMatch(/INBOX_TOKEN_KEY/);
      expect(google.refreshTokensSent).toEqual([]);
      expect(await listTickets({ db: db() })).toHaveLength(9);
    });
  });

  it("deletes nothing when no adapter can read the recorded Inbox's point", async () => {
    await fixtures();
    await db().update(inbox).set({ adapter: "gmail" });

    const { code, err } = await reset({ INBOX_ADAPTER: "gmail" }, () => null);

    expect(code).toBe(1);
    expect(err.trim().split("\n")).toHaveLength(1);
    expect(await listTickets({ db: db() })).toHaveLength(9);
  });

  it("needs no adapter when no Inbox is recorded, whatever INBOX_ADAPTER says", async () => {
    const { code, out } = await reset({ INBOX_ADAPTER: "gmail" }, () => null);

    expect(code).toBe(0);
    expect(out).toContain("No Inbox is connected");
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it.each([
    ["without DEV_TOOLS", { DEV_TOOLS: false }, /DEV_TOOLS=true/],
    ["in production", { NODE_ENV: "production" }, /production/],
  ])("refuses %s and deletes nothing, Actions, Runs, model calls and audit entries included", async (_case, override, message) => {
    await fixtures();
    const [ticket] = await listTickets({ db: db() });
    const runId = "0193f9c0-0000-7000-8000-000000000005";
    await recordFailedRun({ db: db(), runId, ticketId: ticket!.id, at: now, modelCalls: [classifyCall] });
    const actionId = "0193f9c0-0000-7000-8000-0000000000c5";
    await createActions({
      db: db(),
      runId,
      state: "awaiting_approval",
      actor: { by: "routing_rules" },
      now,
      actions: [{ id: actionId, ticketId: ticket!.id, kind: "send_reply", seq: 1, payload: serialisePayload(buildSendReply({ actionId, ticketId: ticket!.id, text: "It ships today." })) }],
    });
    const counts = async () => ({
      tickets: await db().$count(tickets),
      messages: await db().$count(messages),
      runs: await db().$count(runs),
      actions: await db().$count(actions),
      modelCalls: await db().$count(modelCalls),
      auditEntries: await db().$count(auditEntries),
    });
    const before = await counts();
    for (const count of Object.values(before)) expect(count).toBeGreaterThan(0);
    const inboxBefore = await db().select().from(inbox);

    const { code, err } = await reset(override);

    expect(code).toBe(1);
    expect(err).toMatch(message);
    expect(await counts()).toEqual(before);
    expect(await db().select().from(inbox)).toEqual(inboxBefore);
  });

  it("refuses any argument, with the usage", async () => {
    await fixtures();

    const { code, err } = await reset({}, undefined, ["--all"]);

    expect(code).toBe(1);
    expect(err).toMatch(/^usage: npm run tickets:reset/);
    expect(await listTickets({ db: db() })).toHaveLength(9);
  });
});
