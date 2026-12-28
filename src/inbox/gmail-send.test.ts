import { beforeEach, describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import { inbox } from "../db/schema";
import type { SendResult } from "./adapter";
import { gmailInbox } from "./gmail-inbox";
import { ingestMessage } from "./ingest";
import { inboxStatus } from "./inbox-status";
import { decodeEncodedWords } from "./mime-text";
import { getTicketThread } from "./queries";
import { replyArguments, sentReplyMessage } from "./send";
import { syncInbox } from "./sync";
import * as recorded from "./testing/gmail-responses";
import { parsedMessage } from "./testing/parsed-message";
import { encryptRefreshToken } from "./token-crypto";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const now = new Date("2026-12-26T10:00:00Z");
const tokenKey = Buffer.alloc(32, 7);
const INBOX_ADDRESS = "support@demo-store.test";
const ACTION_ID = "0194f0c2-2222-7000-8000-000000000001";
const THREAD_ID = "18f0000000000a01";
const SENT_ID = "18f0000000000f01";

type Answer = Response | Error;

/**
 * A fake Google behind an injected `fetch`. The token endpoint hands out fake access tokens (or
 * `invalid_grant` once the grant is revoked); `messages.send` answers with `sendAnswers` in turn,
 * and its posted bodies are kept. Other Gmail calls go to `route`.
 */
function fakeGoogle(route: (path: string, url: URL) => Answer | undefined = () => undefined) {
  const state = { grantRevoked: false, sendAnswers: [] as Answer[], tokenAnswer: null as (() => Response) | null };
  const sends: { body: { raw: string; threadId: string }; authorization: string | null }[] = [];
  let issued = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.href === "https://oauth2.googleapis.com/token") {
      if (state.grantRevoked) return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (state.tokenAnswer) return state.tokenAnswer();
      issued++;
      return Response.json({ access_token: `fake-access-${issued}`, expires_in: 3599, token_type: "Bearer" });
    }
    const path = url.pathname.replace("/gmail/v1/users/me", "");
    if (path === "/messages/send") {
      expect(init?.method).toBe("POST");
      sends.push({
        body: JSON.parse(String(init?.body)) as { raw: string; threadId: string },
        authorization: new Headers(init?.headers).get("authorization"),
      });
      const answer = state.sendAnswers.shift() ?? Response.json({ id: SENT_ID, threadId: THREAD_ID, labelIds: ["SENT"] });
      if (answer instanceof Error) throw answer;
      return answer;
    }
    const answer = route(path, url);
    if (answer === undefined) throw new Error(`no fake answer for ${path}`);
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof globalThis.fetch;
  return { fetch, state, sends };
}

let google: ReturnType<typeof fakeGoogle>;

beforeEach(async () => {
  google = fakeGoogle();
  await db()
    .insert(inbox)
    .values({
      address: INBOX_ADDRESS,
      adapter: "gmail",
      state: "connected",
      refreshTokenEncrypted: encryptRefreshToken("fake-refresh-token", tokenKey),
      historyPoint: "1000",
      connectedAt: new Date("2026-12-26T09:00:00Z"),
    });
});

function adapter(fake = google) {
  return gmailInbox({
    db: db(),
    settings: {
      GMAIL_CLIENT_ID: "fake-client-id",
      GMAIL_CLIENT_SECRET: "fake-client-secret",
      INBOX_TOKEN_KEY: tokenKey,
      INBOX_RESYNC_MAX_PAGES: 5,
    },
    fetch: fake.fetch,
    now: () => now.getTime(),
  })!;
}

/** Stores a customer Ticket through ingestion: a first email and a follow-up, both from Carol. */
async function carolTicket(input: { subject?: string; followUpReferences?: string | null } = {}) {
  const ingest = (overrides: Parameters<typeof parsedMessage>[0]) =>
    ingestMessage({ db: db(), message: parsedMessage(overrides), inbox: { address: INBOX_ADDRESS }, bodyMaxChars: 8000, onActivity: ignoreActivity, now });
  const first = await ingest({
    gmailMessageId: "18f0000000000c01",
    gmailThreadId: THREAD_ID,
    subject: input.subject ?? "Where is my order?",
    from: { address: "carol+orders@demo-store.test", name: "Carol Nguyen" },
    rfcMessageId: "<CAfake0001@mail.demo-store.test>",
    internalDate: new Date("2026-12-25T10:00:00Z"),
  });
  await ingest({
    gmailMessageId: "18f0000000000c02",
    gmailThreadId: THREAD_ID,
    subject: `Re: ${input.subject ?? "Where is my order?"}`,
    from: { address: "carol+orders@demo-store.test", name: "Carol Nguyen" },
    rfcMessageId: "<CAfake0002@mail.demo-store.test>",
    references: input.followUpReferences === undefined ? "<CAfake0001@mail.demo-store.test>" : input.followUpReferences,
    internalDate: new Date("2026-12-25T11:00:00Z"),
  });
  if (first.kind !== "ingested") throw new Error("the Ticket was not stored");
  return first.ticketId;
}

/** The posted MIME, split into its unfolded headers and its decoded body. */
function mimeOf(raw: string) {
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const split = text.indexOf("\r\n\r\n");
  const headers = new Map<string, string>();
  for (const line of text.slice(0, split).replace(/\r\n[ \t]/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  const body = text.slice(split + 4);
  return { text, headers, body: Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") };
}

async function sendReply(ticketId: string, body = "Your order ships tomorrow.\n\nDemo Store") {
  const args = await replyArguments({ db: db(), ticketId, body, actionId: ACTION_ID });
  if (!args) throw new Error("no reply arguments");
  return adapter().send(args);
}

describe("Gmail send", () => {
  it("posts a plain-text UTF-8 reply into the Ticket's thread, threaded on the latest inbound Message", async () => {
    const ticketId = await carolTicket();

    expect(await sendReply(ticketId, "Héllo Carol,\nit ships tomorrow.")).toEqual({ ok: true, messageId: SENT_ID, threadId: THREAD_ID });

    expect(google.sends).toHaveLength(1);
    const [sent] = google.sends;
    expect(sent!.authorization).toBe("Bearer fake-access-1");
    expect(sent!.body.threadId).toBe(THREAD_ID);
    const mime = mimeOf(sent!.body.raw);
    expect(Object.fromEntries(mime.headers)).toEqual({
      "mime-version": "1.0",
      to: "carol+orders@demo-store.test",
      subject: "Re: Where is my order?",
      "in-reply-to": "<CAfake0002@mail.demo-store.test>",
      references: "<CAfake0001@mail.demo-store.test> <CAfake0002@mail.demo-store.test>",
      "x-action-id": ACTION_ID,
      "content-type": 'text/plain; charset="UTF-8"',
      "content-transfer-encoding": "base64",
    });
    expect(mime.body).toBe("Héllo Carol,\r\nit ships tomorrow.");
  });

  it("sends to the From: address even when the inbound Message's Reply-To differs", async () => {
    // The recorded email has From: carol+orders@demo-store.test and Reply-To: someone-else@demo-store.test.
    const recordedGmail = fakeGoogle((path) =>
      path === "/messages/18f0000000000b01" ? Response.json(recorded.plainAndHtmlMessage) : undefined,
    );
    const message = await adapter(recordedGmail).getMessage("18f0000000000b01");
    if ("gone" in message) throw new Error("expected the recorded message");
    const stored = await ingestMessage({ db: db(), message, inbox: { address: INBOX_ADDRESS }, bodyMaxChars: 8000, onActivity: ignoreActivity, now });
    if (stored.kind !== "ingested") throw new Error("not stored");

    await sendReply(stored.ticketId);

    expect(mimeOf(google.sends[0]!.body.raw).headers.get("to")).toBe("carol+orders@demo-store.test");
  });

  it.each([
    ["Where is my order?", "Re: Where is my order?"],
    ["Re: Where is my order?", "Re: Where is my order?"],
    ["RE: Where is my order?", "RE: Where is my order?"],
    ["re:Where is my order?", "re:Where is my order?"],
    ["Fwd: Where is my order?", "Re: Fwd: Where is my order?"],
  ])("gives the subject %j a single Re: as %j", async (subject, expected) => {
    const ticketId = await carolTicket({ subject });

    await sendReply(ticketId);

    expect(mimeOf(google.sends[0]!.body.raw).headers.get("subject")).toBe(expected);
  });

  it("encodes a non-ASCII subject so it reads back as written", async () => {
    const subject = "Commande n°42 pas arrivée — où est-elle ? Merci de vérifier très vite 🙏";
    const ticketId = await carolTicket({ subject });

    await sendReply(ticketId);

    const header = mimeOf(google.sends[0]!.body.raw).headers.get("subject")!;
    expect(header).toMatch(/^[\x20-\x7e]+$/);
    expect(decodeEncodedWords(header)).toBe(`Re: ${subject}`);
  });

  it("starts References from the latest inbound Message's Message-ID when it had no References", async () => {
    const ticketId = await carolTicket({ followUpReferences: null });

    await sendReply(ticketId);

    expect(mimeOf(google.sends[0]!.body.raw).headers.get("references")).toBe("<CAfake0002@mail.demo-store.test>");
  });

  it("refuses an Action id that isn't a uuid without calling Gmail", async () => {
    const ticketId = await carolTicket();
    const args = await replyArguments({ db: db(), ticketId, body: "Hi", actionId: ACTION_ID });

    expect(await adapter().send({ ...args!, actionId: "not-a-uuid\r\nBcc: x@demo-store.test" })).toEqual({ ok: false, kind: "clear" });
    expect(google.sends).toHaveLength(0);
  });

  it.each(["carol@demo-store.test, x@demo-store.test", "Carol <carol@demo-store.test>", "carol\r\nBcc: x@demo-store.test", "cärol@demo-store.test"])(
    "refuses the recipient %j, which isn't one plain ASCII address, without calling Gmail",
    async (to) => {
      const ticketId = await carolTicket();
      const args = await replyArguments({ db: db(), ticketId, body: "Hi", actionId: ACTION_ID });

      expect(await adapter().send({ ...args!, to })).toEqual({ ok: false, kind: "clear" });
      expect(google.sends).toHaveLength(0);
    },
  );

  it("keeps a line break in a stored header from starting a new header", async () => {
    const ticketId = await carolTicket();
    const args = await replyArguments({ db: db(), ticketId, body: "Hi", actionId: ACTION_ID });

    await adapter().send({ ...args!, subject: "Re: Hi\r\nBcc: x@demo-store.test" });

    const mime = mimeOf(google.sends[0]!.body.raw);
    expect(mime.headers.has("bcc")).toBe(false);
    expect(mime.headers.get("subject")).toBe("Re: Hi Bcc: x@demo-store.test");
  });
});

describe("Gmail send failures", () => {
  const sendWith = async (...answers: Answer[]): Promise<SendResult> => {
    const ticketId = await carolTicket();
    google.state.sendAnswers.push(...answers);
    return sendReply(ticketId);
  };

  it.each([
    ["a 400", () => Response.json(recorded.badRequest, { status: 400 })],
    ["a 403", () => Response.json(recorded.usageLimited, { status: 403 })],
    ["a 404", () => Response.json(recorded.notFound, { status: 404 })],
    ["a 429", () => Response.json(recorded.rateLimited, { status: 429 })],
  ])("is clear on %s, which Google refused before sending", async (_name, answer) => {
    expect(await sendWith(answer())).toEqual({ ok: false, kind: "clear" });
  });

  it.each([
    ["a 500", () => new Response("backend error", { status: 500 })],
    ["a 503", () => new Response("unavailable", { status: 503 })],
    ["a timeout", () => new DOMException("The operation was aborted due to timeout", "TimeoutError")],
    ["a connection reset", () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } })],
    ["a 200 without a message id", () => Response.json({ threadId: THREAD_ID })],
  ])("is unclear on %s, which may or may not have gone out", async (_name, answer) => {
    expect(await sendWith(answer())).toEqual({ ok: false, kind: "unclear" });
  });

  it("retries once with a fresh token after a 401, and sends", async () => {
    expect(await sendWith(Response.json(recorded.unauthenticated, { status: 401 }))).toEqual({
      ok: true,
      messageId: SENT_ID,
      threadId: THREAD_ID,
    });
    expect(google.sends.map((s) => s.authorization)).toEqual(["Bearer fake-access-1", "Bearer fake-access-2"]);
  });

  it("is disconnected, and marks the Inbox so, when Gmail refuses a fresh token too", async () => {
    const refused = () => Response.json(recorded.unauthenticated, { status: 401 });

    expect(await sendWith(refused(), refused())).toEqual({ ok: false, kind: "disconnected" });

    expect(await inboxStatus({ db: db(), settings: { INBOX_ADAPTER: "gmail", INBOX_TOKEN_KEY: tokenKey } })).toMatchObject({
      kind: "disconnected",
    });
    expect((await db().select().from(inbox))[0]).toMatchObject({ state: "disconnected", disconnectedAt: now });
  });

  it("is disconnected, and marks the Inbox so, when the grant lacks the scope to send", async () => {
    expect(await sendWith(Response.json(recorded.insufficientScope, { status: 403 }))).toEqual({ ok: false, kind: "disconnected" });

    expect((await db().select().from(inbox))[0]).toMatchObject({ state: "disconnected", disconnectedAt: now });
  });

  it("is clear when the token refresh fails before anything is sent", async () => {
    const ticketId = await carolTicket();
    google.state.tokenAnswer = () => new Response("unavailable", { status: 503 });

    expect(await sendReply(ticketId)).toEqual({ ok: false, kind: "clear" });
    expect(google.sends).toHaveLength(0);
    expect((await db().select().from(inbox))[0]).toMatchObject({ state: "connected" });
  });

  it("is disconnected, and marks the Inbox so, when Google refuses the stored grant", async () => {
    const ticketId = await carolTicket();
    google.state.grantRevoked = true;

    expect(await sendReply(ticketId)).toEqual({ ok: false, kind: "disconnected" });

    expect(google.sends).toHaveLength(0);
    expect((await db().select().from(inbox))[0]).toMatchObject({ state: "disconnected", disconnectedAt: now });
  });

  it("refuses at once with disconnected while the Inbox is disconnected", async () => {
    const ticketId = await carolTicket();
    await db().update(inbox).set({ state: "disconnected", disconnectedAt: new Date("2026-12-26T09:30:00Z") });

    expect(await sendReply(ticketId)).toEqual({ ok: false, kind: "disconnected" });

    expect(google.sends).toHaveLength(0);
    // The time it was first marked stays.
    expect((await db().select().from(inbox))[0]?.disconnectedAt).toEqual(new Date("2026-12-26T09:30:00Z"));
  });

  it("refuses at once with disconnected when the recorded Inbox is the local one", async () => {
    const ticketId = await carolTicket();
    await db().update(inbox).set({ adapter: "local", refreshTokenEncrypted: null });

    expect(await sendReply(ticketId)).toEqual({ ok: false, kind: "disconnected" });
    expect(google.sends).toHaveLength(0);
  });
});

describe("replyArguments", () => {
  it("is null for a Ticket that doesn't exist", async () => {
    expect(
      await replyArguments({ db: db(), ticketId: "0194f0c2-3333-7000-8000-000000000001", body: "Hi", actionId: ACTION_ID }),
    ).toBeNull();
  });

  it("answers the latest inbound Message, not a later outbound one", async () => {
    const ticketId = await carolTicket();
    await ingestMessage({
      db: db(),
      message: parsedMessage({
        gmailMessageId: "18f0000000000c03",
        gmailThreadId: THREAD_ID,
        labels: ["SENT"],
        from: { address: INBOX_ADDRESS, name: "Demo Store" },
        rfcMessageId: "<ours@mail.demo-store.test>",
        internalDate: new Date("2026-12-25T12:00:00Z"),
      }),
      inbox: { address: INBOX_ADDRESS },
      bodyMaxChars: 8000,
      onActivity: ignoreActivity,
      now,
    });

    expect(await replyArguments({ db: db(), ticketId, body: "More news.", actionId: ACTION_ID })).toEqual({
      threadId: THREAD_ID,
      to: "carol+orders@demo-store.test",
      subject: "Re: Where is my order?",
      inReplyTo: "<CAfake0002@mail.demo-store.test>",
      references: "<CAfake0001@mail.demo-store.test> <CAfake0002@mail.demo-store.test>",
      body: "More news.",
      actionId: ACTION_ID,
    });
  });
});

describe("Gmail reads for the executor", () => {
  it("reads a sent reply's internalDate, or null once it's gone", async () => {
    const fake = fakeGoogle((path, url) => {
      if (path === `/messages/${SENT_ID}`) {
        expect(url.searchParams.get("format")).toBe("minimal");
        return Response.json({ id: SENT_ID, threadId: THREAD_ID, labelIds: ["SENT"], internalDate: "1798279260000", sizeEstimate: 812 });
      }
      if (path === "/messages/18f0000000000fff") return Response.json(recorded.notFound, { status: 404 });
      return undefined;
    });

    expect(await adapter(fake).getSentInternalDate(SENT_ID)).toEqual(new Date(1798279260000));
    expect(await adapter(fake).getSentInternalDate("18f0000000000fff")).toBeNull();
  });

  it("lists a thread's messages with their X-Action-Id, or nothing for an unknown thread", async () => {
    const fake = fakeGoogle((path, url) => {
      if (path === `/threads/${THREAD_ID}`) {
        expect(url.searchParams.get("format")).toBe("metadata");
        expect(url.searchParams.getAll("metadataHeaders")).toEqual(["X-Action-Id"]);
        return Response.json({
          id: THREAD_ID,
          historyId: "500300",
          messages: [
            { id: "18f0000000000c01", threadId: THREAD_ID, labelIds: ["INBOX"], payload: { mimeType: "text/plain", headers: [] } },
            {
              id: SENT_ID,
              threadId: THREAD_ID,
              labelIds: ["SENT"],
              payload: { mimeType: "text/plain", headers: [{ name: "X-Action-Id", value: ACTION_ID }] },
            },
          ],
        });
      }
      if (path === "/threads/18f0000000000aff") return Response.json(recorded.notFound, { status: 404 });
      return undefined;
    });

    expect(await adapter(fake).listThreadActionIds(THREAD_ID)).toEqual([
      { messageId: "18f0000000000c01", actionId: null },
      { messageId: SENT_ID, actionId: ACTION_ID },
    ]);
    expect(await adapter(fake).listThreadActionIds("18f0000000000aff")).toEqual([]);
  });
});

describe("our own Gmail send coming back", () => {
  it("is stored once with its Action id, and the copy history reports is a duplicate that answers nothing", async () => {
    const ticketId = await carolTicket();
    const args = (await replyArguments({ db: db(), ticketId, body: "It ships tomorrow.", actionId: ACTION_ID }))!;
    const sent = await adapter().send(args);
    if (!sent.ok) throw new Error("send failed");
    const sentAt = new Date("2026-12-26T10:01:00Z");

    // The executor stores the outbound Message with the id the send returned.
    expect(
      await ingestMessage({
        db: db(),
        message: sentReplyMessage({ send: args, sent, inboxAddress: INBOX_ADDRESS, internalDate: sentAt }),
        inbox: { address: INBOX_ADDRESS },
        bodyMaxChars: 8000,
        onActivity: ignoreActivity,
        now,
      }),
    ).toMatchObject({ kind: "ingested", direction: "outbound", ticketId });

    // Then history reports the same message, as Gmail stores it.
    const echoed = fakeGoogle((path) => {
      if (path === "/history") {
        return Response.json({
          history: [{ id: "1001", messagesAdded: [{ message: { id: SENT_ID, threadId: THREAD_ID, labelIds: ["SENT"] } }] }],
          historyId: "1001",
        });
      }
      if (path === `/messages/${SENT_ID}`) {
        const copy = recorded.plainMessage({
          id: SENT_ID,
          threadId: THREAD_ID,
          from: `Demo Store <${INBOX_ADDRESS}>`,
          labelIds: ["SENT"],
          internalDate: sentAt,
          subject: "Re: Where is my order?",
          text: "It ships tomorrow.",
        });
        const headers = copy.payload.headers as { name: string; value: string }[];
        return Response.json({ ...copy, payload: { ...copy.payload, headers: [...headers, { name: "X-Action-Id", value: ACTION_ID }] } });
      }
      return undefined;
    });
    expect(await syncInbox({ db: db(), adapter: adapter(echoed), now, bodyMaxChars: 8000, onActivity: ignoreActivity, log: () => {} })).toMatchObject({
      outcome: "synced",
      outbound: 0,
      duplicate: 1,
    });

    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.ticket.status).toBe("processing");
    expect(thread?.messages.map((m) => [m.direction, m.actionId])).toEqual([
      ["inbound", null],
      ["inbound", null],
      ["outbound", ACTION_ID],
    ]);
  });
});
