import { describe, expect, it } from "vitest";
import type { TicketStatus } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "./ingest";
import { getTicketThread, listTickets, needsOperatorByReason, queueCounts, shownReasonCodes, type Queue } from "./queries";
import { closeTicket, transitionTicketStatus } from "./status";
import { parsedMessage } from "./testing/parsed-message";
import { createOperator } from "../operators/operators";
import { TEST_PASSWORD_HASHING } from "../operators/testing";
import { ignoreActivity } from "./testing/activity";
import { cannedResult, refundResult, runWith } from "../approval/testing/canned-runs";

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

describe("needsOperatorByReason", () => {
  it("is empty when nothing needs the Operator", async () => {
    await ticketIn("awaiting_approval");
    expect(await needsOperatorByReason({ db: db() })).toEqual([]);
  });

  it("counts the Tickets needing the Operator by their reason, most first, ties in the wording's order", async () => {
    // Escalated by the agent: the Ticket carries the Run's Escalate code, as the Ticket list shows it.
    const escalate = () => cannedResult({ route: "escalate", reasonCodes: ["upset_customer", "legal_threat"], draft: null });
    await runWith(db(), await newTicket({ at: start }), escalate, minutesLater(1));
    await ticketIn("needs_operator");
    await moveTo(await newTicket({ at: start }), "needs_operator", "has_attachment");
    await moveTo(await newTicket({ at: start }), "needs_operator", "has_attachment");
    await ticketIn("awaiting_approval");
    await ticketIn("answered");

    expect(await needsOperatorByReason({ db: db() })).toEqual([
      { code: "has_attachment", count: 2 },
      { code: "legal_threat", count: 1 },
      { code: "upset_customer", count: 1 },
    ]);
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

  it("leaves the Route slot empty and carries no Run reason codes before the Ticket's first Run", async () => {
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

  it("shows each Ticket's latest Run's Route and Reason codes", async () => {
    const auto = await newTicket({ at: minutesLater(0) });
    await runWith(db(), auto, () => cannedResult(), minutesLater(1));
    const approval = await newTicket({ at: minutesLater(2) });
    await runWith(db(), approval, (id) => refundResult(id), minutesLater(3));
    const escalate = await newTicket({ at: minutesLater(4) });
    await runWith(db(), escalate, () => cannedResult({ route: "escalate", reasonCodes: ["legal_threat", "upset_customer"] }), minutesLater(5));

    const rows = new Map((await listTickets({ db: db(), queue: "all" })).map((t) => [t.id, t]));

    expect(rows.get(auto)).toMatchObject({ route: "auto", reasonCodes: [] });
    expect(rows.get(approval)).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"] });
    expect(rows.get(escalate)).toMatchObject({ route: "escalate", reasonCodes: ["legal_threat", "upset_customer"] });
  });

  it("filters a queue by its Tickets' latest Route, keeping the queue's order", async () => {
    const first = await newTicket({ at: minutesLater(0), subject: "First approval" });
    await runWith(db(), first, (id) => refundResult(id), minutesLater(10));
    const second = await newTicket({ at: minutesLater(1), subject: "Second approval" });
    await runWith(db(), second, (id) => refundResult(id), minutesLater(11));
    const escalated = await newTicket({ at: minutesLater(2), subject: "Escalated" });
    await runWith(db(), escalated, () => cannedResult({ route: "escalate", reasonCodes: ["legal_threat"] }), minutesLater(12));
    await newTicket({ at: minutesLater(3), subject: "No Run yet" });

    const subjects = async (queue: Queue, routeFilter: "all" | "auto" | "approval" | "escalate") =>
      (await listTickets({ db: db(), queue, routeFilter })).map((t) => t.subject);

    expect(await subjects("all", "all")).toEqual(["First approval", "Second approval", "Escalated", "No Run yet"]);
    expect(await subjects("all", "approval")).toEqual(["First approval", "Second approval"]);
    expect(await subjects("all", "escalate")).toEqual(["Escalated"]);
    expect(await subjects("all", "auto")).toEqual([]);
    expect(await subjects("awaiting_approval", "approval")).toEqual(["First approval", "Second approval"]);
    expect(await subjects("needs_operator", "approval")).toEqual([]);
    expect(await subjects("needs_operator", "escalate")).toEqual(["Escalated"]);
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

describe("shownReasonCodes", () => {
  it.each([
    { status: "needs_operator", own: "rejected", run: ["legal_threat"], shown: ["legal_threat", "rejected"] },
    { status: "needs_operator", own: "legal_threat", run: ["legal_threat"], shown: ["legal_threat"] },
    { status: "needs_operator", own: null, run: ["legal_threat"], shown: ["legal_threat"] },
    { status: "answered", own: "rejected", run: ["mutating_action"], shown: ["mutating_action"] },
    { status: "processing", own: null, run: [], shown: [] },
  ] as const)("$status with its own reason $own and the Run's $run shows $shown", ({ status, own, run, shown }) => {
    expect(shownReasonCodes({ status, statusReasonCode: own, runCodes: run })).toEqual(shown);
  });
});
