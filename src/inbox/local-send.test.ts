import { beforeEach, describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import { inbox } from "../db/schema";
import { ingestMessage } from "./ingest";
import { connectLocalInbox, localInboxAdapter, queueLocalInboundEmail } from "./local-adapter";
import { getTicketThread, listTickets } from "./queries";
import { replyArguments, sentReplyMessage } from "./send";
import { syncInbox } from "./sync";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const now = new Date("2026-12-26T10:00:00Z");
const minutesLater = (n: number) => new Date(now.getTime() + n * 60_000);
const INBOX_ADDRESS = "support@demo-store.test";
const ACTION_ID = "0194f0c2-4444-7000-8000-000000000001";

const adapter = (at = minutesLater(5)) => localInboxAdapter({ db: db(), address: INBOX_ADDRESS, now: () => at });

function sync(at = minutesLater(10)) {
  return syncInbox({ db: db(), adapter: adapter(), now: at, bodyMaxChars: 8000, onActivity: ignoreActivity, log: () => {} });
}

/** A local Inbox with one Ticket from Alice, synced. */
async function aliceTicket() {
  await connectLocalInbox({ db: db(), adapter: adapter(), now });
  const { threadId } = await queueLocalInboundEmail({
    db: db(),
    inboxAddress: INBOX_ADDRESS,
    now,
    email: { fromAddress: "alice@demo-store.test", fromName: "Alice Morgan", subject: "Refund please", body: "I'd like a refund.", thread: null },
  });
  await sync(minutesLater(1));
  const [ticket] = await listTickets({ db: db() });
  return { threadId, ticketId: ticket!.id };
}

async function reply(ticketId: string) {
  const args = (await replyArguments({ db: db(), ticketId, body: "Refunded today.", actionId: ACTION_ID }))!;
  return { args, sent: await adapter().send(args) };
}

let ticket: { threadId: string; ticketId: string };

beforeEach(async () => {
  ticket = await aliceTicket();
});

describe("local send", () => {
  it("records the reply in the local adapter's table, and sync stores it once as our own send", async () => {
    const { sent } = await reply(ticket.ticketId);
    expect(sent).toEqual({ ok: true, messageId: expect.stringMatching(/^local-message-/), threadId: ticket.threadId });

    expect(await sync()).toMatchObject({ outcome: "synced", ingested: 0, outbound: 1, duplicate: 0 });
    expect(await sync(minutesLater(11))).toMatchObject({ outcome: "synced", outbound: 0, duplicate: 0 });

    const thread = await getTicketThread({ db: db(), ticketId: ticket.ticketId });
    expect(thread?.ticket.status).toBe("processing");
    expect(thread?.messages.at(-1)).toMatchObject({
      direction: "outbound",
      fromAddress: INBOX_ADDRESS,
      newContent: "Refunded today.",
      actionId: ACTION_ID,
      internalDate: minutesLater(5),
    });
    expect(thread?.messages).toHaveLength(2);
  });

  it("is a duplicate in sync once the caller stored it with the returned id", async () => {
    const { args, sent } = await reply(ticket.ticketId);
    if (!sent.ok) throw new Error("send failed");
    const sentAt = await adapter().getSentInternalDate(sent.messageId);
    expect(sentAt).toEqual(minutesLater(5));

    await ingestMessage({
      db: db(),
      message: sentReplyMessage({ send: args, sent, inboxAddress: INBOX_ADDRESS, internalDate: sentAt! }),
      inbox: { address: INBOX_ADDRESS },
      bodyMaxChars: 8000,
      onActivity: ignoreActivity,
      now: minutesLater(6),
    });

    expect(await sync()).toMatchObject({ outcome: "synced", outbound: 0, duplicate: 1 });
    const thread = await getTicketThread({ db: db(), ticketId: ticket.ticketId });
    expect(thread?.messages.map((m) => [m.direction, m.actionId])).toEqual([
      ["inbound", null],
      ["outbound", ACTION_ID],
    ]);
    expect(thread?.ticket.status).toBe("processing");
  });

  it("refuses at once with disconnected when the recorded Inbox isn't the local one", async () => {
    await db().update(inbox).set({ adapter: "gmail" });

    expect((await reply(ticket.ticketId)).sent).toEqual({ ok: false, kind: "disconnected" });
    await db().update(inbox).set({ adapter: "local" });
    expect(await sync()).toMatchObject({ outbound: 0 });
  });

  it("refuses an Action id that isn't a uuid as clear, recording nothing", async () => {
    const args = (await replyArguments({ db: db(), ticketId: ticket.ticketId, body: "Hi", actionId: ACTION_ID }))!;

    expect(await adapter().send({ ...args, actionId: "not-a-uuid" })).toEqual({ ok: false, kind: "clear" });
    expect(await sync()).toMatchObject({ outbound: 0 });
  });
});

describe("local reads for the executor", () => {
  it("reads a sent reply's internalDate, or null for an unknown id", async () => {
    const { sent } = await reply(ticket.ticketId);
    if (!sent.ok) throw new Error("send failed");

    expect(await adapter().getSentInternalDate(sent.messageId)).toEqual(minutesLater(5));
    expect(await adapter().getSentInternalDate("local-message-unknown")).toBeNull();
  });

  it("lists a thread's messages oldest first with their X-Action-Id, or nothing for an unknown thread", async () => {
    const { sent } = await reply(ticket.ticketId);
    if (!sent.ok) throw new Error("send failed");

    expect(await adapter().listThreadActionIds(ticket.threadId)).toEqual([
      { messageId: expect.stringMatching(/^local-message-/), actionId: null },
      { messageId: sent.messageId, actionId: ACTION_ID },
    ]);
    expect(await adapter().listThreadActionIds("local-thread-unknown")).toEqual([]);
  });
});
