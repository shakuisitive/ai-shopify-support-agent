import { describe, expect, it } from "vitest";
import type { TicketStatus } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "./ingest";
import { getTicketThread, listTickets, queueCounts, type Queue } from "./queries";
import { closeTicket, transitionTicketStatus } from "./status";
import { parsedMessage } from "./testing/parsed-message";
import { createOperator } from "../operators/operators";
import { TEST_PASSWORD_HASHING } from "../operators/testing";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const inbox = { address: "support@demo-store.test" };
const start = new Date("2026-12-26T08:00:00Z");
const minutesLater = (n: number) => new Date(start.getTime() + n * 60_000);

/** Numbers each Message and thread, so every ingested Message gets its own Gmail ids. */
let nextNumber = 0;

/** A Ticket opened by a customer email sent at `at`, still in `processing`. */
async function newTicket(input: { at: Date; subject?: string; name?: string }): Promise<string> {
  const n = (nextNumber += 1);
  const result = await ingestMessage({
    db: db(),
    inbox,
    bodyMaxChars: 8000,
    onActivity: ignoreActivity,
    now: input.at,
    message: parsedMessage({
      gmailMessageId: `msg-${n}`,
      gmailThreadId: `thread-${n}`,
      from: { address: `customer${n}@demo-store.test`, name: input.name ?? `Customer ${n}` },
      internalDate: input.at,
      rfcMessageId: `<msg-${n}@demo-store.test>`,
      subject: input.subject ?? `Question ${n}`,
    }),
  });
  if (result.kind !== "ingested") throw new Error(`expected a Ticket, got ${result.kind}`);
  ticketThreads.set(result.ticketId, `thread-${n}`);
  return result.ticketId;
}

const ticketThreads = new Map<string, string>();

function threadOf(ticketId: string): string {
  const thread = ticketThreads.get(ticketId);
  if (thread === undefined) throw new Error(`no thread for ${ticketId}`);
  return thread;
}

/** An Operator's reply typed in Gmail, which answers the Ticket and ends its wait. */
async function replyFromGmail(ticketId: string, at: Date) {
  const n = (nextNumber += 1);
  const result = await ingestMessage({
    db: db(),
    inbox,
    bodyMaxChars: 8000,
    onActivity: ignoreActivity,
    now: at,
    message: parsedMessage({
      gmailMessageId: `msg-${n}`,
      gmailThreadId: threadOf(ticketId),
      labels: ["SENT"],
      from: { address: inbox.address, name: "Demo Store" },
      internalDate: at,
      rfcMessageId: `<msg-${n}@demo-store.test>`,
      subject: "Re: question",
      text: "Thanks, sorted.",
    }),
  });
  if (result.kind !== "ingested" || result.ticketId !== ticketId) throw new Error(`expected a reply on ${ticketId}`);
}

async function moveTo(ticketId: string, to: TicketStatus, reasonCode?: "legal_threat" | "has_attachment") {
  const moved = await transitionTicketStatus({
    db: db(),
    ticketId,
    from: "processing",
    to,
    reasonCode: to === "needs_operator" ? (reasonCode ?? "legal_threat") : undefined,
    actor: { by: "routing_rules" },
    now: minutesLater(1),
  });
  if (!moved.changed) throw new Error(`could not move the Ticket to ${to}`);
}

async function ticketIn(status: TicketStatus, at = start): Promise<string> {
  const id = await newTicket({ at });
  if (status !== "processing") await moveTo(id, status);
  return id;
}

describe("queueCounts", () => {
  it("is zero everywhere with no Tickets", async () => {
    expect(await queueCounts({ db: db() })).toEqual({
      awaiting_approval: 0,
      needs_operator: 0,
      answered: 0,
      all: 0,
    });
  });

  it("counts each status in its queue, Answered including executing and All including processing and closed", async () => {
    await ticketIn("processing");
    await ticketIn("awaiting_approval");
    await ticketIn("awaiting_approval");
    await ticketIn("needs_operator");
    await ticketIn("answered");
    await ticketIn("executing");
    const closed = await ticketIn("processing");
    const operator = await createOperator({
      db: db(),
      email: "dana@demo-store.test",
      name: "Dana",
      password: "a long enough password",
      hashing: TEST_PASSWORD_HASHING,
      now: start,
    });
    if (!operator.ok) throw new Error("could not create the Operator");
    const operatorId = operator.operator.id;
    await closeTicket({ db: db(), ticketId: closed, from: "processing", operatorId, now: minutesLater(2) });

    expect(await queueCounts({ db: db() })).toEqual({
      awaiting_approval: 2,
      needs_operator: 1,
      answered: 2,
      all: 7,
    });
  });
});

describe("listTickets", () => {
  it("lists only the queue's Tickets", async () => {
    const awaiting = await ticketIn("awaiting_approval");
    const needsYou = await ticketIn("needs_operator");
    const answered = await ticketIn("answered");
    const executing = await ticketIn("executing");
    const processing = await ticketIn("processing");

    const ids = async (queue: Queue) =>
      (await listTickets({ db: db(), queue })).map((t) => t.id).sort();

    expect(await ids("awaiting_approval")).toEqual([awaiting]);
    expect(await ids("needs_operator")).toEqual([needsYou]);
    expect(await ids("answered")).toEqual([answered, executing].sort());
    expect(await ids("all")).toEqual([awaiting, needsYou, answered, executing, processing].sort());
  });

  it("puts the longest-waiting Ticket first, then Tickets with nothing waiting, latest Message first", async () => {
    await newTicket({ at: minutesLater(10), subject: "Waiting since 10" });
    await newTicket({ at: minutesLater(5), subject: "Waiting since 5" });
    const repliedEarly = await newTicket({ at: minutesLater(0), subject: "Replied at 20" });
    await replyFromGmail(repliedEarly, minutesLater(20));
    const repliedLate = await newTicket({ at: minutesLater(1), subject: "Replied at 30" });
    await replyFromGmail(repliedLate, minutesLater(30));

    const rows = await listTickets({ db: db(), queue: "all" });

    expect(rows.map((t) => t.subject)).toEqual(["Waiting since 5", "Waiting since 10", "Replied at 30", "Replied at 20"]);
    expect(rows.map((t) => t.waitingSince)).toEqual([minutesLater(5), minutesLater(10), null, null]);
  });

  it("leaves the Route slot empty and carries no Run reason codes until agent runs exist", async () => {
    await ticketIn("awaiting_approval");

    expect(await listTickets({ db: db(), queue: "awaiting_approval" })).toMatchObject([{ route: null, reasonCodes: [] }]);
  });

  it("shows why a Ticket needs the Operator", async () => {
    const id = await newTicket({ at: start });
    await moveTo(id, "needs_operator", "has_attachment");

    expect(await listTickets({ db: db(), queue: "needs_operator" })).toMatchObject([
      { id, route: null, reasonCodes: ["has_attachment"] },
    ]);
  });

  it("finds nothing for a single Route, since no Ticket has a Route before agent runs exist", async () => {
    await ticketIn("awaiting_approval");

    expect(await listTickets({ db: db(), queue: "all", routeFilter: "all" })).toHaveLength(1);
    expect(await listTickets({ db: db(), queue: "all", routeFilter: "approval" })).toEqual([]);
  });
});

describe("getTicketThread", () => {
  it("returns the Ticket with its Messages oldest first, even when one arrived late", async () => {
    const ticketId = await newTicket({ at: start, subject: "Mug arrived broken", name: "Grace Lee" });
    await replyFromGmail(ticketId, minutesLater(20));
    const late = await ingestMessage({
      db: db(),
      inbox,
      bodyMaxChars: 40,
      onActivity: ignoreActivity,
      now: minutesLater(30),
      message: parsedMessage({
        gmailMessageId: "late-photo",
        gmailThreadId: threadOf(ticketId),
        from: { address: "grace@demo-store.test", name: "Grace Lee" },
        internalDate: minutesLater(10),
        rfcMessageId: "<late-photo@demo-store.test>",
        subject: "Re: Mug arrived broken",
        text: "Here are the photos of the broken handle and the box it came in.\n\n> My mug arrived broken.",
        attachmentCount: 2,
      }),
    });
    expect(late).toMatchObject({ kind: "ingested", ticketId });

    const thread = await getTicketThread({ db: db(), ticketId });

    expect(thread?.ticket).toMatchObject({ id: ticketId, subject: "Mug arrived broken", status: "processing" });
    expect(thread?.messages.map((m) => [m.direction, m.internalDate])).toEqual([
      ["inbound", start],
      ["inbound", minutesLater(10)],
      ["outbound", minutesLater(20)],
    ]);
    expect(thread?.messages[1]).toMatchObject({
      fromAddress: "grace@demo-store.test",
      fromName: "Grace Lee",
      newContent: "Here are the photos of the broken handle",
      fullText: "Here are the photos of the broken handle and the box it came in.\n\n> My mug arrived broken.",
      bodyTruncated: true,
      attachmentCount: 2,
    });
    expect(thread?.messages[2]).toMatchObject({
      fromAddress: inbox.address,
      newContent: "Thanks, sorted.",
      bodyTruncated: false,
      attachmentCount: 0,
    });
  });

  it("leaves the Route, the Reason codes and the summary empty until agent runs exist", async () => {
    const ticketId = await ticketIn("needs_operator");

    const thread = await getTicketThread({ db: db(), ticketId });

    expect(thread?.ticket).toMatchObject({ route: null, reasonCodes: [], summary: null });
  });

  it("is null for an unknown or malformed Ticket id", async () => {
    await newTicket({ at: start });

    for (const ticketId of ["0190b4a0-0000-7000-8000-000000000000", "not-a-ticket", "", "1; drop table tickets"]) {
      expect(await getTicketThread({ db: db(), ticketId })).toBeNull();
    }
  });
});
