import { describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import type { ParsedMessage } from "./adapter";
import { simulateEmail, type DevToolsSettings } from "./dev-tools";
import { ingestMessage } from "./ingest";
import { connectLocalInbox, localInboxAdapter, queueLocalInboundEmail } from "./local-adapter";
import { getTicketThread, listTickets } from "./queries";
import { syncInbox } from "./sync";

const db = useTestDb();
const now = new Date("2026-12-25T10:00:00Z");
const minutesLater = (n: number) => new Date(now.getTime() + n * 60_000);

const devTools: DevToolsSettings = {
  DEV_TOOLS: true,
  NODE_ENV: "development",
  INBOX_ADAPTER: "local",
  LOCAL_INBOX_ADDRESS: "support@demo-store.test",
  INBOX_BODY_MAX_CHARS: 8000,
};

const alice = { fromAddress: "alice@demo-store.test", fromName: "Alice Morgan" };

function simulate(input: Partial<Parameters<typeof simulateEmail>[0]["email"]> = {}, at = now) {
  return simulateEmail({
    db: db(),
    settings: devTools,
    now: at,
    email: {
      ...alice,
      subject: "Where is my order?",
      body: "Hi, my order hasn't arrived yet.",
      replyToTicketId: null,
      ...input,
    },
  });
}

describe("a simulated email", () => {
  it("in a new thread becomes a Ticket in processing with one unprocessed Message", async () => {
    const result = await simulate();

    expect(result).toEqual({ ok: true, ticketId: expect.any(String) });
    const tickets = await listTickets({ db: db() });
    expect(tickets).toEqual([
      {
        id: result.ok && result.ticketId,
        customerName: "Alice Morgan",
        customerEmail: "alice@demo-store.test",
        subject: "Where is my order?",
        status: "processing",
        lastMessageAt: now,
      },
    ]);
    const thread = await getTicketThread({ db: db(), ticketId: result.ok ? result.ticketId : "" });
    expect(thread?.ticket).toMatchObject({ status: "processing", waitingSince: now, createdAt: now });
    expect(thread?.messages).toEqual([
      {
        id: expect.any(String),
        direction: "inbound",
        fromAddress: "alice@demo-store.test",
        fromName: "Alice Morgan",
        internalDate: now,
        newContent: "Hi, my order hasn't arrived yet.",
        fullText: "Hi, my order hasn't arrived yet.",
        bodyTruncated: false,
        attachmentCount: 0,
        actionId: null,
        processedAt: null,
      },
    ]);
  });
});

function ticketIdOf(result: Awaited<ReturnType<typeof simulate>>): string {
  if (!result.ok) throw new Error(`expected a Ticket, got ${result.error}`);
  return result.ticketId;
}

describe("a simulated reply", () => {
  it("adds a second Message to the same Ticket, oldest first", async () => {
    const ticketId = ticketIdOf(await simulate());

    const reply = await simulate(
      { subject: "Re: Where is my order?", body: "Any news?", replyToTicketId: ticketId },
      minutesLater(30),
    );

    expect(reply).toEqual({ ok: true, ticketId });
    expect(await listTickets({ db: db() })).toMatchObject([{ id: ticketId, lastMessageAt: minutesLater(30) }]);
    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.messages.map((m) => [m.newContent, m.processedAt])).toEqual([
      ["Hi, my order hasn't arrived yet.", null],
      ["Any news?", null],
    ]);
    expect(thread?.ticket).toMatchObject({ subject: "Where is my order?", status: "processing", waitingSince: now });
  });

  it("refuses a Ticket that doesn't exist and stores nothing", async () => {
    for (const replyToTicketId of ["0190b4a0-0000-7000-8000-000000000000", "not-a-uuid"]) {
      expect(await simulate({ replyToTicketId })).toEqual({ ok: false, error: "unknown_ticket" });
    }
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("refuses an empty subject or body and a From that isn't an address", async () => {
    expect(await simulate({ fromAddress: "alice at demo-store" })).toEqual({ ok: false, error: "invalid_from" });
    expect(await simulate({ subject: "  " })).toEqual({ ok: false, error: "empty_subject" });
    expect(await simulate({ body: "\n" })).toEqual({ ok: false, error: "empty_body" });
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("lists Tickets latest Message first", async () => {
    await simulate({ subject: "First" });
    await simulate({ fromAddress: "bob@demo-store.test", fromName: "Bob Turner", subject: "Second" }, minutesLater(5));

    expect((await listTickets({ db: db() })).map((t) => t.subject)).toEqual(["Second", "First"]);
  });
});

describe("the dev tools guard on the Simulate form", () => {
  it.each([
    ["without DEV_TOOLS", { DEV_TOOLS: false }, "dev_tools_off"],
    ["in production", { NODE_ENV: "production" }, "production"],
    ["without the local adapter", { INBOX_ADAPTER: "gmail" as const }, "not_local_adapter"],
  ])("refuses %s and stores nothing", async (_case, override, error) => {
    const result = await simulateEmail({
      db: db(),
      settings: { ...devTools, ...override },
      now,
      email: { ...alice, subject: "Hello", body: "Hello", replyToTicketId: null },
    });

    expect(result).toEqual({ ok: false, error });
    expect(await listTickets({ db: db() })).toEqual([]);
  });
});

const inboxAddress = "support@demo-store.test";
const log = () => {};

function parsed(overrides: Partial<ParsedMessage> = {}): ParsedMessage {
  return {
    gmailMessageId: "msg-1",
    gmailThreadId: "thread-1",
    labels: ["INBOX"],
    from: { address: "carol@demo-store.test", name: "Carol Nguyen" },
    internalDate: now,
    rfcMessageId: "<msg-1@demo-store.test>",
    references: null,
    subject: "Refund please",
    text: "I'd like a refund.",
    html: null,
    attachmentCount: 0,
    autoSubmitted: null,
    precedence: null,
    actionId: null,
    ...overrides,
  };
}

function ingest(message: ParsedMessage, at = now) {
  return ingestMessage({ db: db(), message, inbox: { address: inboxAddress }, bodyMaxChars: 8000, now: at });
}

describe("ingestMessage", () => {
  it("ignores a Gmail message id it has already stored", async () => {
    const first = await ingest(parsed());

    expect(first).toMatchObject({ kind: "ingested", newTicket: true });
    expect(await ingest(parsed({ text: "a second copy" }))).toEqual({ kind: "duplicate" });
    const thread = await getTicketThread({ db: db(), ticketId: first.kind === "ingested" ? first.ticketId : "" });
    expect(thread?.messages.map((m) => m.newContent)).toEqual(["I'd like a refund."]);
  });

  it("stores the customer address trimmed and lowercased with its +tag", async () => {
    await ingest(parsed({ from: { address: " Carol+Orders@Demo-Store.test ", name: null } }));

    expect(await listTickets({ db: db() })).toMatchObject([
      { customerEmail: "carol+orders@demo-store.test", customerName: null },
    ]);
  });

  it("keeps waiting_since at the oldest customer Message not yet followed by a store Message", async () => {
    const first = await ingest(parsed({ gmailMessageId: "in-1", internalDate: minutesLater(0) }));
    const ticketId = first.kind === "ingested" ? first.ticketId : "";
    const waitingSince = async () => (await getTicketThread({ db: db(), ticketId }))?.ticket.waitingSince;

    await ingest(parsed({ gmailMessageId: "in-2", internalDate: minutesLater(10) }));
    expect(await waitingSince()).toEqual(minutesLater(0));

    const reply = await ingest(
      parsed({
        gmailMessageId: "out-1",
        labels: ["SENT"],
        internalDate: minutesLater(20),
        from: { address: inboxAddress, name: "Store" },
      }),
    );
    expect(reply).toMatchObject({ kind: "ingested", newTicket: false });
    expect(await waitingSince()).toBeNull();

    await ingest(parsed({ gmailMessageId: "in-3", internalDate: minutesLater(40) }));
    expect(await waitingSince()).toEqual(minutesLater(40));
    // A customer Message that arrives late but was sent before the store reply doesn't count as waiting.
    await ingest(parsed({ gmailMessageId: "in-late", internalDate: minutesLater(15) }));
    expect(await waitingSince()).toEqual(minutesLater(40));

    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.ticket.lastMessageAt).toEqual(minutesLater(40));
    expect(thread?.messages.map((m) => m.direction)).toEqual(["inbound", "inbound", "inbound", "outbound", "inbound"]);
  });

  it("skips mail from the Inbox in a thread that isn't a Ticket", async () => {
    expect(await ingest(parsed({ labels: ["SENT"], from: { address: inboxAddress, name: null } }))).toEqual({
      kind: "skipped",
      reason: "outbound_unknown_thread",
    });
    expect(await listTickets({ db: db() })).toEqual([]);
  });
});

describe("syncInbox with the local adapter", () => {
  const adapter = () => localInboxAdapter({ db: db(), address: inboxAddress });
  const queue = (fromAddress: string, at: Date) =>
    queueLocalInboundEmail({
      db: db(),
      inboxAddress,
      now: at,
      email: { fromAddress, fromName: null, subject: "Hello", body: "Hello", thread: null },
    });

  it("does nothing until an Inbox is connected", async () => {
    await queue("dan@demo-store.test", now);

    expect(await syncInbox({ db: db(), adapter: adapter(), now, bodyMaxChars: 8000, log })).toEqual({ outcome: "not_connected" });
    expect(await listTickets({ db: db() })).toEqual([]);
  });

  it("ingests only mail queued after connecting, and advances the point so mail is read once", async () => {
    await queue("dan@demo-store.test", now);
    await connectLocalInbox({ db: db(), adapter: adapter(), now });
    await queue("erin@demo-store.test", minutesLater(1));
    await queue("frank@demo-store.test", minutesLater(2));

    expect(await syncInbox({ db: db(), adapter: adapter(), now: minutesLater(3), bodyMaxChars: 8000, log })).toEqual({
      outcome: "synced",
      ingested: 2,
      duplicate: 0,
      outbound: 0,
      skipped: expect.objectContaining({ spam: 0 }),
      gone: 0,
    });
    expect(await syncInbox({ db: db(), adapter: adapter(), now: minutesLater(4), bodyMaxChars: 8000, log })).toMatchObject({
      outcome: "synced",
      ingested: 0,
    });
    expect((await listTickets({ db: db() })).map((t) => t.customerEmail)).toEqual([
      "frank@demo-store.test",
      "erin@demo-store.test",
    ]);
  });
});
