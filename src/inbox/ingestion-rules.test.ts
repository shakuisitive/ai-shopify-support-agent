import { beforeEach, describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import type { TicketStatus } from "../db/schema";
import { connectLocalInbox, localInboxAdapter, queueLocalMessage, type LocalMailboxMessage } from "./local-adapter";
import { getTicketThread, listTickets } from "./queries";
import { transitionTicketStatus } from "./status";
import { syncInbox } from "./sync";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const inboxAddress = "support@demo-store.test";
const now = new Date("2026-12-26T09:00:00Z");
const minutesLater = (n: number) => new Date(now.getTime() + n * 60_000);

const adapter = () => localInboxAdapter({ db: db(), address: inboxAddress });
let logs: string[] = [];
let threadCount = 0;

beforeEach(async () => {
  logs = [];
  await connectLocalInbox({ db: db(), adapter: adapter(), now });
});

function queue(overrides: Partial<LocalMailboxMessage> = {}) {
  return queueLocalMessage({
    db: db(),
    message: {
      threadId: `thread-${++threadCount}`,
      labels: ["INBOX", "UNREAD"],
      fromHeader: '"Alice Morgan" <alice@demo-store.test>',
      toAddress: inboxAddress,
      subject: "Where is my order?",
      textBody: "Hi, my order hasn't arrived yet.",
      htmlBody: null,
      internalDate: now,
      ...overrides,
    },
  });
}

function sync(options: { at?: Date; bodyMaxChars?: number; onlyTo?: string } = {}) {
  return syncInbox({
    db: db(),
    adapter: adapter(),
    now: options.at ?? minutesLater(1),
    bodyMaxChars: options.bodyMaxChars ?? 8000,
    onlyTo: options.onlyTo ?? null,
    onActivity: ignoreActivity,
    log: (line) => logs.push(line),
  });
}

const noSkips = {
  spam: 0,
  not_inbox: 0,
  own_address: 0,
  auto_submitted: 0,
  bulk: 0,
  bounce: 0,
  no_sender: 0,
  list_mail: 0,
  no_reply_sender: 0,
  outbound_unknown_thread: 0,
  not_to_support_address: 0,
};

async function onlyThread() {
  const [ticket] = await listTickets({ db: db() });
  if (!ticket) throw new Error("expected a Ticket");
  return (await getTicketThread({ db: db(), ticketId: ticket.id }))!;
}

describe("the ingestion filters", () => {
  it.each<[string, Partial<LocalMailboxMessage>, keyof typeof noSkips]>([
    ["spam", { labels: ["SPAM", "UNREAD"] }, "spam"],
    ["spam, even from the Inbox address with SENT", { labels: ["SPAM", "SENT"], fromHeader: inboxAddress }, "spam"],
    ["mail outside the Inbox", { labels: ["CATEGORY_UPDATES", "UNREAD"] }, "not_inbox"],
    ["our own address without SENT", { fromHeader: `"Demo Store" <${inboxAddress}>` }, "own_address"],
    ["an auto-reply", { autoSubmitted: "auto-replied" }, "auto_submitted"],
    ["auto-generated mail", { autoSubmitted: "Auto-Generated" }, "auto_submitted"],
    ["Precedence: bulk", { precedence: "bulk" }, "bulk"],
    ["Precedence: list", { precedence: "list" }, "bulk"],
    ["Precedence: junk", { precedence: " Junk " }, "bulk"],
    ["a bounce from mailer-daemon", { fromHeader: "Mail Delivery Subsystem <MAILER-DAEMON@demo-store.test>" }, "bounce"],
    ["a bounce from postmaster", { fromHeader: "postmaster@demo-store.test" }, "bounce"],
    ["a From with no address", { fromHeader: "Alice Morgan" }, "no_sender"],
    ["a newsletter with List-Unsubscribe", { listUnsubscribe: "<https://news.example.com/u>" }, "list_mail"],
    ["a mailing list with List-Id", { listId: "<deals.news.example.com>" }, "list_mail"],
    ["a no-reply sender", { fromHeader: "Example Bank <No-Reply+alerts@example.com>" }, "no_reply_sender"],
  ])("skips %s and counts it by reason", async (_case, overrides, reason) => {
    await queue(overrides);

    expect(await sync()).toEqual({
      outcome: "synced",
      ingested: 0,
      outbound: 0,
      duplicate: 0,
      gone: 0,
      resync: null,
      skipped: { ...noSkips, [reason]: 1 },
    });
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("lets through Auto-Submitted: no and an ordinary Precedence", async () => {
    await queue({ autoSubmitted: "no", precedence: "first-class" });

    expect(await sync()).toMatchObject({ ingested: 1, skipped: noSkips });
  });

  it("writes one log line per sync with counts only", async () => {
    await queue({ labels: ["SPAM"], subject: "Win a prize" });
    await queue({ precedence: "bulk", fromHeader: "Newsletter <news@demo-store.test>" });
    const { messageId, threadId } = await queue({ fromHeader: "Bob Turner <bob+orders@demo-store.test>" });

    await sync();

    expect(logs).toHaveLength(1);
    const [line] = logs;
    expect(line).toContain("ingested=1");
    expect(line).toContain("spam=1");
    expect(line).toContain("bulk=1");
    for (const secret of ["@", "demo-store", "Bob", "Win a prize", "Where is my order", "arrived", messageId, threadId]) {
      expect(line).not.toContain(secret);
    }
  });
});

describe("syncing with a support address set", () => {
  const supportAddress = "owner+store@example.com";

  it("opens Tickets only for mail sent to the support address and counts the rest", async () => {
    await queue({ toAddress: "Owner <OWNER+Store@example.com>", subject: "Where is order #1001?" });
    await queue({ toAddress: "owner@example.com", fromHeader: "Friend <friend@example.com>", subject: "Dinner?" });

    expect(await sync({ onlyTo: supportAddress })).toMatchObject({
      ingested: 1,
      skipped: { ...noSkips, not_to_support_address: 1 },
    });
    expect((await listTickets({ db: db() })).map((t) => t.subject)).toEqual(["Where is order #1001?"]);
    expect(logs[0]).toContain("not_to_support_address=1");
  });

  it("still lets in a customer's answer to our reply, which comes to the account's own address", async () => {
    const { threadId } = await queue({ toAddress: supportAddress });
    await sync({ onlyTo: supportAddress });
    await queue({
      threadId,
      labels: ["SENT"],
      fromHeader: `"Demo Store" <${inboxAddress}>`,
      toAddress: "alice@demo-store.test",
      subject: "Re: Where is my order?",
      textBody: "It ships tomorrow.",
      internalDate: minutesLater(10),
    });
    await queue({
      threadId,
      toAddress: inboxAddress,
      subject: "Re: Where is my order?",
      textBody: "Thanks, and can it come by Friday?",
      internalDate: minutesLater(20),
    });

    expect(await sync({ at: minutesLater(21), onlyTo: supportAddress })).toMatchObject({
      ingested: 1,
      outbound: 1,
      skipped: noSkips,
    });
    const thread = await onlyThread();
    expect(thread.messages.map((m) => m.direction)).toEqual(["inbound", "outbound", "inbound"]);
  });
});

describe("mail from the Inbox address with SENT", () => {
  async function customerTicket() {
    const { threadId } = await queue();
    await sync();
    const [ticket] = await listTickets({ db: db() });
    return { threadId, ticketId: ticket!.id };
  }

  const storeReply = (threadId: string, overrides: Partial<LocalMailboxMessage> = {}) =>
    queue({
      threadId,
      labels: ["SENT"],
      fromHeader: `"Demo Store" <${inboxAddress}>`,
      subject: "Re: Where is my order?",
      textBody: "It ships tomorrow.",
      internalDate: minutesLater(10),
      ...overrides,
    });

  it("is an Operator's reply when it has no Action id: stored as a store Message and the Ticket answered", async () => {
    const { threadId, ticketId } = await customerTicket();
    await storeReply(threadId);

    expect(await sync({ at: minutesLater(11) })).toMatchObject({ ingested: 0, outbound: 1, skipped: noSkips });
    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.ticket).toMatchObject({
      status: "answered",
      statusChangedBy: "ingestion",
      statusChangedAt: minutesLater(11),
      waitingSince: null,
    });
    expect(thread?.messages.at(-1)).toMatchObject({
      direction: "outbound",
      fromAddress: inboxAddress,
      fromName: "Demo Store",
      newContent: "It ships tomorrow.",
      actionId: null,
      processedAt: null,
    });
  });

  it.each<TicketStatus>(["awaiting_approval", "needs_operator"])("answers a Ticket in %s", async (status) => {
    const { threadId, ticketId } = await customerTicket();
    await moveTo(ticketId, status);
    await storeReply(threadId);

    await sync({ at: minutesLater(11) });

    expect((await getTicketThread({ db: db(), ticketId }))?.ticket.status).toBe("answered");
  });

  it.each<TicketStatus>(["executing", "closed"])("leaves a Ticket in %s as it is", async (status) => {
    const { threadId, ticketId } = await customerTicket();
    await moveTo(ticketId, status);
    await storeReply(threadId);

    expect(await sync({ at: minutesLater(11) })).toMatchObject({ outbound: 1 });

    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.ticket.status).toBe(status);
    expect(thread?.messages.map((m) => m.direction)).toEqual(["inbound", "outbound"]);
  });

  it("is stored with its Action id when it carries X-Action-Id, and changes no status", async () => {
    const { threadId, ticketId } = await customerTicket();
    const actionId = "0194f0c2-1111-7000-8000-000000000001";
    await storeReply(threadId, { actionId });

    expect(await sync({ at: minutesLater(11) })).toMatchObject({ outbound: 1 });

    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.ticket.status).toBe("processing");
    expect(thread?.messages.at(-1)).toMatchObject({ direction: "outbound", actionId });
  });

  it("is skipped in a thread that isn't a Ticket", async () => {
    await storeReply("thread-nobody-knows");

    expect(await sync()).toMatchObject({ outbound: 0, skipped: { ...noSkips, outbound_unknown_thread: 1 } });
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("counts as ours with a display name or as a bare address, in any case", async () => {
    const { threadId, ticketId } = await customerTicket();
    await storeReply(threadId, { fromHeader: inboxAddress });
    await storeReply(threadId, { fromHeader: `Demo Store <Support@Demo-Store.test>`, internalDate: minutesLater(20) });

    expect(await sync({ at: minutesLater(21) })).toMatchObject({ outbound: 2, skipped: noSkips });

    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.messages.map((m) => [m.direction, m.fromAddress, m.fromName])).toEqual([
      ["inbound", "alice@demo-store.test", "Alice Morgan"],
      ["outbound", inboxAddress, null],
      ["outbound", inboxAddress, "Demo Store"],
    ]);
  });
});

describe("a Message whose Message-ID is already stored on its Ticket", () => {
  const replyId = "<reply-1@mail.demo-store.test>";

  it("is a duplicate when the store's reply arrives again under another Gmail id, in a later sync", async () => {
    const { threadId } = await queue();
    await sync();
    const reply = {
      threadId,
      labels: ["SENT"],
      fromHeader: `"Demo Store" <${inboxAddress}>`,
      subject: "Re: Where is my order?",
      textBody: "It ships tomorrow.",
      internalDate: minutesLater(10),
      rfcMessageId: replyId,
    };
    await queue(reply);
    expect(await sync({ at: minutesLater(11) })).toMatchObject({ outbound: 1, duplicate: 0 });
    await queue(reply);

    expect(await sync({ at: minutesLater(12) })).toMatchObject({ outbound: 0, duplicate: 1 });
    expect((await onlyThread()).messages.map((m) => m.direction)).toEqual(["inbound", "outbound"]);
  });

  it("is a duplicate for a customer's email too, in the same sync", async () => {
    const { threadId } = await queue({ rfcMessageId: "<first@demo-store.test>" });
    await sync();
    const followUp = { threadId, rfcMessageId: "<second@demo-store.test>", internalDate: minutesLater(5) };
    await queue(followUp);
    await queue(followUp);

    expect(await sync({ at: minutesLater(6) })).toMatchObject({ ingested: 1, duplicate: 1 });
    expect((await onlyThread()).messages).toHaveLength(2);
  });

  it("is stored when the same Message-ID is on another Ticket", async () => {
    await queue({ rfcMessageId: replyId });
    await queue({ rfcMessageId: replyId });

    expect(await sync()).toMatchObject({ ingested: 2, duplicate: 0 });
    expect(await listTickets({ db: db() })).toHaveLength(2);
  });

  it("is stored each time when it has no Message-ID", async () => {
    const { threadId } = await queue();
    await sync();
    await queue({ threadId, rfcMessageId: null, internalDate: minutesLater(5) });
    await queue({ threadId, rfcMessageId: null, internalDate: minutesLater(5) });

    expect(await sync({ at: minutesLater(6) })).toMatchObject({ ingested: 2, duplicate: 0 });
  });
});

async function moveTo(ticketId: string, to: TicketStatus) {
  const result = await transitionTicketStatus({
    db: db(),
    ticketId,
    from: "processing",
    to,
    reasonCode: to === "needs_operator" ? "rejected" : undefined,
    actor: { by: "routing_rules" },
    now: minutesLater(5),
  });
  if (!result.changed) throw new Error(`could not move the Ticket to ${to}`);
}

describe("the customer on a Ticket", () => {
  it("is the parsed From: address, trimmed and lowercased with its +tag, named by its display name", async () => {
    await queue({ fromHeader: '"Carol Nguyen" < Carol+Orders@Demo-Store.test >' });

    await sync();

    expect(await listTickets({ db: db() })).toMatchObject([
      { customerEmail: "carol+orders@demo-store.test", customerName: "Carol Nguyen" },
    ]);
  });

  it("keeps the first Message's subject when a reply changes it", async () => {
    const { threadId } = await queue({ subject: "Damaged mug" });
    await sync();
    await queue({ threadId, subject: "Re: Damaged mug (photos)", internalDate: minutesLater(5) });
    await sync({ at: minutesLater(6) });

    expect(await listTickets({ db: db() })).toMatchObject([{ subject: "Damaged mug" }]);
  });
});

describe("a Message body", () => {
  it("prefers the text part over the HTML part", async () => {
    await queue({ textBody: "Plain words.", htmlBody: "<p>HTML words.</p>" });
    await sync();

    expect((await onlyThread()).messages[0]).toMatchObject({ newContent: "Plain words.", fullText: "Plain words." });
  });

  it("converts HTML-only mail to text", async () => {
    await queue({
      textBody: null,
      htmlBody: '<div><p>Hello <b>there</b>,</p><p>Order <a href="https://demo-store.test/o/1001">#1001</a> is late.</p></div>',
    });
    await sync();

    expect((await onlyThread()).messages[0]?.newContent).toBe("Hello there,\n\nOrder #1001 is late.");
  });

  it("drops quoted history from the new content and keeps it in the full text", async () => {
    const text = [
      "Any news on this?",
      "",
      "On Mon, Dec 21, 2026 at 9:00 AM Alice Morgan <alice@demo-store.test> wrote:",
      "> Hi, my order hasn't arrived yet.",
      ">",
      "> Thanks",
    ].join("\n");
    await queue({ textBody: text });
    await sync();

    expect((await onlyThread()).messages[0]).toMatchObject({ newContent: "Any news on this?", fullText: text });
  });

  it("drops an attribution line wrapped over two lines and quoted lines inside the reply", async () => {
    await queue({
      textBody: [
        "> Can you check the size?",
        "It's a medium.",
        "",
        "On Mon, Dec 21, 2026 at 9:00 AM Demo Store <support@demo-store.test>",
        "wrote:",
        "> Thanks for your order.",
      ].join("\n"),
    });
    await sync();

    expect((await onlyThread()).messages[0]?.newContent).toBe("It's a medium.");
  });

  it("drops a Gmail attribution line wrapped right after the < of the sender's address", async () => {
    await queue({
      textBody: [
        "Thanks, that works for me.",
        "",
        "On Sat, Dec 26, 2026 at 11:48 PM Alice Morgan <",
        "alice@demo-store.test> wrote:",
        "",
        "> Could you change the delivery address?",
      ].join("\n"),
    });
    await sync();

    const { newContent } = (await onlyThread()).messages[0]!;
    expect(newContent).toBe("Thanks, that works for me.");
    expect(newContent).not.toContain("alice@demo-store.test");
  });

  it("drops a wrapped Gmail attribution line that ends the email", async () => {
    await queue({
      textBody: ["Thanks, that works for me.", "", "On Sat, Dec 26, 2026 at 11:48 PM Alice Morgan <", "alice@demo-store.test> wrote:"].join("\n"),
    });
    await sync();

    expect((await onlyThread()).messages[0]?.newContent).toBe("Thanks, that works for me.");
  });

  it("keeps a customer's own line that starts with On, even above one ending in wrote:", async () => {
    const text = ["On Monday I ordered two mugs.", "My friend wrote:", "they're lovely"].join("\n");
    await queue({ textBody: text });
    await sync();

    expect((await onlyThread()).messages[0]?.newContent).toBe(text);
  });

  it("drops quoted history from HTML-only mail", async () => {
    await queue({
      textBody: null,
      htmlBody:
        '<div>Still waiting.</div><div class="gmail_quote"><div class="gmail_attr">On Mon, Dec 21, 2026 at 9:00 AM ' +
        "Alice Morgan &lt;alice@demo-store.test&gt; wrote:<br></div><blockquote>Where is my order?</blockquote></div>",
    });
    await sync();

    expect((await onlyThread()).messages[0]?.newContent).toBe("Still waiting.");
  });

  it("caps the new content at the body limit and flags it", async () => {
    await queue({ textBody: "x".repeat(25) });
    await queue({ textBody: "y".repeat(20), fromHeader: "bob@demo-store.test" });
    await sync({ bodyMaxChars: 20 });

    const tickets = await listTickets({ db: db() });
    const bodies = await Promise.all(
      tickets.map(async (t) => (await getTicketThread({ db: db(), ticketId: t.id }))!.messages[0]!),
    );
    expect(bodies.map((m) => [m.newContent, m.bodyTruncated, m.fullText.length]).sort()).toEqual([
      ["x".repeat(20), true, 25],
      ["y".repeat(20), false, 20],
    ]);
  });

  it("keeps the full text up to 100,000 characters", async () => {
    await queue({ textBody: "z".repeat(100_050) });
    await sync();

    const [message] = (await onlyThread()).messages;
    expect(message?.fullText).toHaveLength(100_000);
    expect(message).toMatchObject({ newContent: "z".repeat(8000), bodyTruncated: true });
  });

  it("counts attachments", async () => {
    await queue({ attachmentCount: 2 });
    await sync();

    expect((await onlyThread()).messages[0]?.attachmentCount).toBe(2);
  });

  it("is dated by internalDate, not by when the sync ran", async () => {
    const sent = new Date("2026-12-25T22:15:00Z");
    await queue({ internalDate: sent });
    await sync({ at: minutesLater(30) });

    const thread = await onlyThread();
    expect(thread.messages[0]?.internalDate).toEqual(sent);
    expect(thread.ticket).toMatchObject({ createdAt: sent, lastMessageAt: sent, waitingSince: sent });
  });
});
