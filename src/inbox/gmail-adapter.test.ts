import { describe, expect, it } from "vitest";
import { InboxAdapterError } from "./adapter";
import { messageBody } from "./body";
import { gmailAccessTokens } from "./gmail-access-token";
import { gmailInboxAdapter } from "./gmail-adapter";
import * as recorded from "./testing/gmail-responses";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Route = (url: URL) => Response | Error | undefined;

/**
 * A fake Google over an injected `fetch`. The token endpoint hands out numbered fake access
 * tokens; every Gmail call goes to `route`, and is refused if it doesn't answer.
 */
function harness(route: Route, options: { resyncMaxPages?: number; tokenAnswer?: () => Response } = {}) {
  const calls: { url: URL; authorization: string | null }[] = [];
  let issued = 0;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.href === "https://oauth2.googleapis.com/token") {
      issued++;
      return options.tokenAnswer?.() ?? json({ access_token: `fake-access-${issued}`, expires_in: 3599, token_type: "Bearer" });
    }
    calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    const answer = route(url);
    if (answer === undefined) throw new Error(`no recorded answer for ${url.pathname}${url.search}`);
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  const tokens = gmailAccessTokens({
    clientId: "fake-client-id",
    clientSecret: "fake-client-secret",
    loadRefreshToken: async () => "fake-refresh-token",
    fetch: fakeFetch,
    now: () => Date.parse("2026-12-25T10:00:00Z"),
  });
  const adapter = gmailInboxAdapter({
    fetch: fakeFetch,
    tokens,
    resyncMaxPages: options.resyncMaxPages ?? 5,
    connection: { isConnected: async () => true, markDisconnected: async () => {} },
  });
  return { adapter, calls, issued: () => issued };
}

const path = (url: URL) => url.pathname.replace("/gmail/v1/users/me", "");

function messageRoute(byId: Record<string, unknown>): Route {
  return (url) => {
    const match = /^\/messages\/([^/]+)$/.exec(path(url));
    if (!match) return undefined;
    const body = byId[match[1]!];
    return body ? json(body) : json(recorded.notFound, 404);
  };
}

async function failureOf(promise: Promise<unknown>): Promise<InboxAdapterError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof InboxAdapterError) return error;
    throw error;
  }
  throw new Error("expected an InboxAdapterError");
}

describe("Gmail adapter: listChangesSince", () => {
  it("pages through history and returns the added messages with the new point, skipping drafts", async () => {
    const h = harness((url) => {
      if (path(url) !== "/history") return undefined;
      return json(url.searchParams.get("pageToken") === "fake-history-page-2" ? recorded.historyPage2 : recorded.historyPage1);
    });

    const result = await h.adapter.listChangesSince("500100");

    expect(result).toEqual({
      kind: "changes",
      historyPoint: "500110",
      changes: [
        { messageId: "18f0000000000c01", threadId: "18f0000000000a01", labels: ["UNREAD", "CATEGORY_PERSONAL", "INBOX"] },
        { messageId: "18f0000000000c03", threadId: "18f0000000000a03", labels: ["INBOX", "UNREAD"] },
        { messageId: "18f0000000000c04", threadId: "18f0000000000a01", labels: ["SENT"] },
        { messageId: "18f0000000000c05", threadId: "18f0000000000a04", labels: [] },
      ],
    });
    expect(h.calls).toHaveLength(2);
    for (const call of h.calls) {
      expect(call.url.href.startsWith(`${API}/history?`)).toBe(true);
      expect(call.url.searchParams.get("startHistoryId")).toBe("500100");
      expect(call.url.searchParams.getAll("historyTypes")).toEqual(["messageAdded"]);
      expect(call.authorization).toBe("Bearer fake-access-1");
    }
    expect(h.calls[0]!.url.searchParams.has("pageToken")).toBe(false);
    expect(h.calls[1]!.url.searchParams.get("pageToken")).toBe("fake-history-page-2");
  });

  it("never fetches a draft autosave", async () => {
    const h = harness((url) => (path(url) === "/history" ? json({ ...recorded.historyPage1, nextPageToken: undefined }) : undefined));

    const result = await h.adapter.listChangesSince("500100");

    expect(result.kind === "changes" && result.changes.map((c) => c.messageId)).not.toContain("18f0000000000c02");
    expect(h.calls.map((c) => path(c.url))).toEqual(["/history"]);
  });

  it("lists each message once even when history names it twice", async () => {
    const page = { history: [recorded.historyPage1.history[0], recorded.historyPage1.history[0]], historyId: "500110" };
    const h = harness((url) => (path(url) === "/history" ? json(page) : undefined));

    const result = await h.adapter.listChangesSince("500100");

    expect(result.kind === "changes" && result.changes).toHaveLength(1);
  });

  it("returns no changes and Gmail's current point when nothing happened", async () => {
    const h = harness((url) => (path(url) === "/history" ? json(recorded.historyEmpty) : undefined));

    expect(await h.adapter.listChangesSince("500190")).toEqual({ kind: "changes", changes: [], historyPoint: "500200" });
  });

  it("signals history_expired on a 404 instead of failing", async () => {
    const h = harness((url) => (path(url) === "/history" ? json(recorded.notFound, 404) : undefined));

    expect(await h.adapter.listChangesSince("1")).toEqual({ kind: "history_expired" });
  });
});

describe("Gmail adapter: getMessage", () => {
  it("reads the headers, labels, internalDate and both text parts of a customer email", async () => {
    const h = harness(messageRoute({ "18f0000000000b01": recorded.plainAndHtmlMessage }));

    const message = await h.adapter.getMessage("18f0000000000b01");

    expect(message).toEqual({
      gmailMessageId: "18f0000000000b01",
      gmailThreadId: "18f0000000000a01",
      labels: ["INBOX", "UNREAD", "CATEGORY_PERSONAL"],
      from: { address: "carol+orders@demo-store.test", name: "Carol Nguyen" },
      autoSubmitted: null,
      precedence: null,
      listId: null,
      listUnsubscribe: null,
      recipients: ["support@demo-store.test"],
      internalDate: new Date("2026-12-25T10:00:00Z"),
      rfcMessageId: "<CAfake0001@mail.demo-store.test>",
      references: null,
      subject: "Where is my order?",
      text: "Hi, my order #1001 hasn't arrived. Café order, ☕ thanks!\r\n",
      html: '<div dir="ltr">Hi, my order <b>#1001</b> hasn\'t arrived.</div>',
      attachmentCount: 0,
      actionId: null,
    });
    expect(h.calls[0]!.url.href).toBe(`${API}/messages/18f0000000000b01?format=full`);
  });

  it("passes an HTML-only email through for conversion, decoded with its charset", async () => {
    const h = harness(messageRoute({ "18f0000000000b02": recorded.htmlOnlyLatin1Message }));

    const message = await h.adapter.getMessage("18f0000000000b02");

    expect(message).toMatchObject({ text: null, html: "<p>Bitte die Adresse ändern.</p>", subject: "Adresse ändern" });
  });

  it("gives a stored body from the plain-text part when there is one, and from the HTML when it's all there is", async () => {
    const h = harness(
      messageRoute({ "18f0000000000b01": recorded.plainAndHtmlMessage, "18f0000000000b02": recorded.htmlOnlyLatin1Message }),
    );
    const bodyOf = async (id: string) => {
      const message = await h.adapter.getMessage(id);
      if ("gone" in message) throw new Error("expected a message");
      return messageBody({ text: message.text, html: message.html, maxChars: 8000 }).newContent;
    };

    expect(await bodyOf("18f0000000000b01")).toBe("Hi, my order #1001 hasn't arrived. Café order, ☕ thanks!");
    expect(await bodyOf("18f0000000000b02")).toBe("Bitte die Adresse ändern.");
  });

  it("reads a sender with no display name the same way as one with a name", async () => {
    const h = harness(messageRoute({ "18f0000000000b02": recorded.htmlOnlyLatin1Message }));

    expect(await h.adapter.getMessage("18f0000000000b02")).toMatchObject({
      from: { address: "dan@demo-store.test", name: null },
    });
  });

  it("uses Gmail's internalDate to the millisecond, not the Date header", async () => {
    const h = harness(messageRoute({ "18f0000000000b02": recorded.htmlOnlyLatin1Message }));

    expect(await h.adapter.getMessage("18f0000000000b02")).toMatchObject({
      internalDate: new Date("2026-12-25T11:00:00.123Z"),
    });
  });

  it("counts attachments, inline or not, at any depth, without fetching them", async () => {
    const h = harness(messageRoute({ "18f0000000000b03": recorded.withAttachmentsMessage }));

    const message = await h.adapter.getMessage("18f0000000000b03");

    expect(message).toMatchObject({
      attachmentCount: 2,
      text: "The box arrived damaged, photo attached.",
      html: null,
      from: { address: "carol@demo-store.test", name: "Nguyen, Carol" },
    });
    expect(h.calls.map((c) => path(c.url))).toEqual(["/messages/18f0000000000b03"]);
  });

  it("reads X-Action-Id, References and the SENT label on our own reply", async () => {
    const h = harness(messageRoute({ "18f0000000000b04": recorded.ourSendMessage }));

    expect(await h.adapter.getMessage("18f0000000000b04")).toMatchObject({
      labels: ["SENT"],
      from: { address: "support@demo-store.test", name: null },
      actionId: "0193f000-0000-7000-8000-00000000a001",
      references: "<CAfake0000@mail.demo-store.test> <CAfake0001@mail.demo-store.test>",
      subject: "Re: Where is my order?",
    });
  });

  it("decodes encoded display names and subjects, and reads Auto-Submitted and Precedence", async () => {
    const h = harness(messageRoute({ "18f0000000000b05": recorded.encodedHeadersMessage }));

    expect(await h.adapter.getMessage("18f0000000000b05")).toMatchObject({
      from: { address: "jose@demo-store.test", name: "José García" },
      subject: "Abwesenheitsnotiz: bin im Urlaub ☀",
      autoSubmitted: "auto-replied",
      precedence: "bulk",
    });
  });

  it("reads List-Id and List-Unsubscribe, and every To, Cc and Delivered-To address, parsed", async () => {
    const h = harness(messageRoute({ "18f0000000000b07": recorded.listMailMessage }));

    expect(await h.adapter.getMessage("18f0000000000b07")).toMatchObject({
      listId: "Weekly deals <deals.news.example.com>",
      listUnsubscribe: "<https://news.example.com/unsubscribe>, <mailto:leave@news.example.com>",
      recipients: ["owner+store@example.com", "friend@example.com", "team@example.com", "owner@example.com"],
    });
  });

  it("never reads Reply-To or Return-Path as the sender", async () => {
    const h = harness(messageRoute({ "18f0000000000b01": recorded.plainAndHtmlMessage }));

    const message = await h.adapter.getMessage("18f0000000000b01");

    expect(JSON.stringify(message)).not.toContain("someone-else@");
    expect(JSON.stringify(message)).not.toContain("bounces+");
  });

  it("reads a part in a charset it doesn't know as UTF-8", async () => {
    const h = harness(messageRoute({ "18f0000000000b06": recorded.unknownCharsetMessage }));

    expect(await h.adapter.getMessage("18f0000000000b06")).toMatchObject({ text: "Hello" });
  });

  it("returns gone on a 404", async () => {
    const h = harness(messageRoute({}));

    expect(await h.adapter.getMessage("18f0000000000dead")).toEqual({ gone: true });
  });
});

describe("Gmail adapter: listRecentInbox", () => {
  const since = new Date("2026-12-20T08:30:00.900Z");

  it("lists Inbox mail after the given time, page by page", async () => {
    const h = harness((url) => {
      if (path(url) !== "/messages") return undefined;
      return json(
        url.searchParams.get("pageToken") === "fake-list-page-2"
          ? recorded.inboxListPage(["18f0000000000e03"])
          : recorded.inboxListPage(["18f0000000000e01", "18f0000000000e02"], "fake-list-page-2"),
      );
    });

    const { changes, capped } = await h.adapter.listRecentInbox(since);

    expect(changes.map((c) => c.messageId)).toEqual(["18f0000000000e01", "18f0000000000e02", "18f0000000000e03"]);
    expect(capped).toBe(false);
    expect(changes[0]).toEqual({ messageId: "18f0000000000e01", threadId: "18f00000000a0000", labels: ["INBOX"] });
    expect(h.calls[0]!.url.searchParams.get("q")).toBe(`in:inbox after:${Math.floor(since.getTime() / 1000)}`);
    expect(h.calls[1]!.url.searchParams.get("pageToken")).toBe("fake-list-page-2");
  });

  it("stops after the configured number of pages and says it stopped early", async () => {
    let page = 0;
    const h = harness(
      (url) => {
        if (path(url) !== "/messages") return undefined;
        page++;
        return json(recorded.inboxListPage([`18f000000000f00${page}`], `fake-list-page-${page + 1}`));
      },
      { resyncMaxPages: 3 },
    );

    const { changes, capped } = await h.adapter.listRecentInbox(since);

    expect(changes).toHaveLength(3);
    expect(capped).toBe(true);
    expect(h.calls).toHaveLength(3);
  });

  it("returns nothing when no Inbox mail matches", async () => {
    const h = harness((url) => (path(url) === "/messages" ? json(recorded.inboxListEmpty) : undefined));

    expect(await h.adapter.listRecentInbox(since)).toEqual({ changes: [], capped: false });
  });
});

describe("Gmail adapter: profile", () => {
  it("reads the current history point and the Inbox address, lowercased", async () => {
    const h = harness((url) => (path(url) === "/profile" ? json(recorded.profile) : undefined));

    expect(await h.adapter.currentHistoryPoint()).toBe("500300");
    expect(await h.adapter.profileAddress()).toBe("support@demo-store.test");
  });
});

describe("Gmail adapter: failures", () => {
  it("refreshes the access token once and reuses it across calls", async () => {
    const h = harness((url) => (path(url) === "/profile" ? json(recorded.profile) : undefined));

    await h.adapter.currentHistoryPoint();
    await h.adapter.profileAddress();

    expect(h.issued()).toBe(1);
    expect(h.calls.map((c) => c.authorization)).toEqual(["Bearer fake-access-1", "Bearer fake-access-1"]);
  });

  it("fails disconnected when Google refuses the refresh with invalid_grant, calling no Gmail API", async () => {
    const h = harness(() => json(recorded.profile), {
      tokenAnswer: () => json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400),
    });

    expect((await failureOf(h.adapter.listChangesSince("500100"))).kind).toBe("disconnected");
    expect(h.calls).toEqual([]);
  });

  it.each([
    ["a network error", () => new TypeError("fetch failed")],
    ["a timeout", () => Object.assign(new Error("timed out"), { name: "TimeoutError" })],
    ["a 500", () => new Response("backend error", { status: 500 })],
    ["a 429", () => json(recorded.rateLimited, 429)],
    ["a 403 usage limit", () => json(recorded.usageLimited, 403)],
  ])("fails transient on %s", async (_case, answer) => {
    const h = harness(() => answer());

    expect((await failureOf(h.adapter.getMessage("18f0000000000b01"))).kind).toBe("transient");
    expect((await failureOf(h.adapter.listChangesSince("500100"))).kind).toBe("transient");
  });

  it("fails transient on a 401 and gets a fresh access token next time", async () => {
    let first = true;
    const h = harness((url) => {
      if (path(url) !== "/profile") return undefined;
      if (first) {
        first = false;
        return json(recorded.unauthenticated, 401);
      }
      return json(recorded.profile);
    });

    expect((await failureOf(h.adapter.currentHistoryPoint())).kind).toBe("transient");
    expect(await h.adapter.currentHistoryPoint()).toBe("500300");
    expect(h.calls.map((c) => c.authorization)).toEqual(["Bearer fake-access-1", "Bearer fake-access-2"]);
  });

  it.each([
    ["another 4xx", () => json(recorded.badRequest, 400)],
    ["an answer of the wrong shape", () => json({ history: "nope" })],
  ])("fails unexpected on %s", async (_case, answer) => {
    const h = harness(() => answer());

    expect((await failureOf(h.adapter.listChangesSince("500100"))).kind).toBe("unexpected");
  });

  it("names only the kind in the error, never a token or id", async () => {
    const h = harness(() => json(recorded.badRequest, 400));

    const error = await failureOf(h.adapter.getMessage("18f0000000000b01"));

    expect(error.message).not.toMatch(/fake-access|18f0/);
  });
});
