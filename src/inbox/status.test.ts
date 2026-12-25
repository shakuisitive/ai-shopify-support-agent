import { describe, expect, it } from "vitest";
import type { TicketStatus } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "./ingest";
import { getTicketThread } from "./queries";
import { closeTicket, reopenTicket, transitionTicketStatus } from "./status";
import { createOperator } from "../operators/operators";
import { TEST_PASSWORD_HASHING } from "../operators/testing";

const db = useTestDb();
const now = new Date("2026-12-26T09:00:00Z");
const later = new Date("2026-12-26T09:30:00Z");

let messageCount = 0;

/** A Ticket in `processing`, opened by a customer email. */
async function newTicket(): Promise<string> {
  messageCount += 1;
  const result = await ingestMessage({
    db: db(),
    inbox: { address: "support@demo-store.test" },
    now,
    message: {
      gmailMessageId: `msg-${messageCount}`,
      gmailThreadId: `thread-${messageCount}`,
      labels: ["INBOX"],
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: now,
      rfcMessageId: `<msg-${messageCount}@demo-store.test>`,
      references: null,
      subject: "Damaged mug",
      text: "My mug arrived broken.",
      attachmentCount: 0,
    },
  });
  if (result.kind !== "ingested") throw new Error(`expected a Ticket, got ${result.kind}`);
  return result.ticketId;
}

async function statusOf(ticketId: string) {
  const thread = await getTicketThread({ db: db(), ticketId });
  if (!thread) throw new Error("Ticket not found");
  const t = thread.ticket;
  return {
    status: t.status,
    reasonCode: t.statusReasonCode,
    changedAt: t.statusChangedAt,
    changedBy: t.statusChangedBy,
    operatorId: t.statusChangedByOperatorId,
  };
}

describe("transitionTicketStatus", () => {
  it("moves a Ticket from the expected status and records who changed it and when", async () => {
    const ticketId = await newTicket();

    const result = await transitionTicketStatus({
      db: db(),
      ticketId,
      from: "processing",
      to: "answered",
      actor: { by: "executor" },
      now: later,
    });

    expect(result).toEqual({ changed: true });
    expect(await statusOf(ticketId)).toEqual({
      status: "answered",
      reasonCode: null,
      changedAt: later,
      changedBy: "executor",
      operatorId: null,
    });
  });

  /** A Ticket moved from `processing` to `status` by the routing rules. */
  async function ticketIn(status: TicketStatus): Promise<string> {
    const ticketId = await newTicket();
    if (status === "processing") return ticketId;
    const moved = await transitionTicketStatus({
      db: db(),
      ticketId,
      from: "processing",
      to: status,
      reasonCode: status === "needs_operator" ? "legal_threat" : undefined,
      actor: { by: "routing_rules" },
      now,
    });
    if (!moved.changed) throw new Error(`could not move a new Ticket to ${status}`);
    return ticketId;
  }

  // The allowed table, written out from the spec.
  const allowed: [TicketStatus, TicketStatus][] = [
    ["awaiting_approval", "processing"],
    ["needs_operator", "processing"],
    ["executing", "processing"],
    ["answered", "processing"],
    ["closed", "processing"],
    ["processing", "awaiting_approval"],
    ["processing", "needs_operator"],
    ["processing", "executing"],
    ["processing", "answered"],
    ["processing", "closed"],
    ["awaiting_approval", "executing"],
    ["awaiting_approval", "needs_operator"],
    ["awaiting_approval", "answered"],
    ["awaiting_approval", "closed"],
    ["executing", "answered"],
    ["executing", "needs_operator"],
    ["needs_operator", "executing"],
    ["needs_operator", "answered"],
    ["needs_operator", "closed"],
    ["answered", "closed"],
    ["answered", "needs_operator"],
    ["closed", "needs_operator"],
  ];

  it.each(allowed)("allows %s → %s", async (from, to) => {
    const ticketId = await ticketIn(from);

    const result = await transitionTicketStatus({
      db: db(),
      ticketId,
      from,
      to,
      reasonCode: to === "needs_operator" ? "action_failed" : undefined,
      actor: { by: "sweep" },
      now: later,
    });

    expect(result).toEqual({ changed: true });
    expect(await statusOf(ticketId)).toMatchObject({
      status: to,
      reasonCode: to === "needs_operator" ? "action_failed" : null,
      changedBy: "sweep",
    });
  });

  const refused: [TicketStatus, TicketStatus][] = [
    ["executing", "closed"],
    ["executing", "awaiting_approval"],
    ["closed", "answered"],
    ["closed", "executing"],
    ["answered", "executing"],
    ["needs_operator", "awaiting_approval"],
    ["answered", "answered"],
  ];

  it.each(refused)("refuses %s → %s and writes nothing", async (from, to) => {
    const ticketId = await ticketIn(from);
    const before = await statusOf(ticketId);

    const result = await transitionTicketStatus({
      db: db(),
      ticketId,
      from,
      to,
      actor: { by: "executor" },
      now: later,
    });

    expect(result).toEqual({ changed: false, why: "not_allowed" });
    expect(await statusOf(ticketId)).toEqual(before);
  });

  it("refuses needs_operator without a Reason code", async () => {
    const ticketId = await newTicket();

    const result = await transitionTicketStatus({
      db: db(),
      ticketId,
      from: "processing",
      to: "needs_operator",
      actor: { by: "routing_rules" },
      now: later,
    });

    expect(result).toEqual({ changed: false, why: "reason_code_required" });
    expect(await statusOf(ticketId)).toMatchObject({ status: "processing", changedAt: now });
  });

  it("clears the Reason code when the Ticket leaves needs_operator", async () => {
    const ticketId = await ticketIn("needs_operator");

    await transitionTicketStatus({
      db: db(),
      ticketId,
      from: "needs_operator",
      to: "answered",
      actor: { by: "executor" },
      now: later,
    });

    expect(await statusOf(ticketId)).toMatchObject({ status: "answered", reasonCode: null });
  });

  it("changes nothing when the Ticket has already moved on from the expected status", async () => {
    const ticketId = await ticketIn("answered");

    const result = await transitionTicketStatus({
      db: db(),
      ticketId,
      from: "awaiting_approval",
      to: "closed",
      actor: { by: "sweep" },
      now: later,
    });

    expect(result).toEqual({ changed: false, why: "stale" });
    expect(await statusOf(ticketId)).toMatchObject({ status: "answered", changedAt: now });
  });
});

async function newOperator(email = "hana@demo-store.test", name = "Hana Kim"): Promise<string> {
  const created = await createOperator({
    db: db(),
    now,
    email,
    name,
    password: "correct horse battery staple",
    hashing: TEST_PASSWORD_HASHING,
  });
  if (!created.ok) throw new Error(`could not create an Operator: ${created.error}`);
  return created.operator.id;
}

async function moveTo(ticketId: string, to: TicketStatus) {
  const moved = await transitionTicketStatus({
    db: db(),
    ticketId,
    from: "processing",
    to,
    reasonCode: to === "needs_operator" ? "legal_threat" : undefined,
    actor: { by: "routing_rules" },
    now,
  });
  if (!moved.changed) throw new Error(`could not move a new Ticket to ${to}`);
}

describe("closeTicket", () => {
  it("closes the Ticket and stores the Operator who closed it and when", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();
    await moveTo(ticketId, "answered");

    expect(await closeTicket({ db: db(), ticketId, operatorId, now: later })).toEqual({ changed: true });

    expect(await statusOf(ticketId)).toEqual({
      status: "closed",
      reasonCode: null,
      changedAt: later,
      changedBy: "operator",
      operatorId,
    });
    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.ticket.statusChangedByOperatorName).toBe("Hana Kim");
  });

  it("is refused while the Ticket is executing", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();
    await moveTo(ticketId, "executing");

    expect(await closeTicket({ db: db(), ticketId, operatorId, now: later })).toEqual({
      changed: false,
      why: "executing",
    });
    expect(await statusOf(ticketId)).toMatchObject({ status: "executing", changedBy: "routing_rules" });
  });

  it("gives one change and one no-op when two Operators close the same Ticket at once", async () => {
    const first = await newOperator();
    const second = await newOperator("ivan@demo-store.test", "Ivan Petrov");
    const ticketId = await newTicket();
    await moveTo(ticketId, "awaiting_approval");

    const results = await Promise.all([
      closeTicket({ db: db(), ticketId, operatorId: first, now: later }),
      closeTicket({ db: db(), ticketId, operatorId: second, now: later }),
    ]);

    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(results.filter((r) => !r.changed)).toHaveLength(1);
    expect(await statusOf(ticketId)).toMatchObject({ status: "closed" });
  });

  it("does nothing to a Ticket that is already closed", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();
    await moveTo(ticketId, "closed");

    expect(await closeTicket({ db: db(), ticketId, operatorId, now: later })).toEqual({
      changed: false,
      why: "already_closed",
    });
    expect(await statusOf(ticketId)).toMatchObject({ changedBy: "routing_rules", operatorId: null });
  });

  it("reports an unknown Ticket", async () => {
    const operatorId = await newOperator();

    expect(
      await closeTicket({ db: db(), ticketId: "0190b4a0-0000-7000-8000-000000000000", operatorId, now: later }),
    ).toEqual({ changed: false, why: "unknown_ticket" });
  });
});

describe("reopenTicket", () => {
  it("puts a closed Ticket in needs_operator with the reopened code and the Operator who reopened it", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();
    await closeTicket({ db: db(), ticketId, operatorId, now });

    expect(await reopenTicket({ db: db(), ticketId, operatorId, now: later })).toEqual({ changed: true });

    expect(await statusOf(ticketId)).toEqual({
      status: "needs_operator",
      reasonCode: "reopened",
      changedAt: later,
      changedBy: "operator",
      operatorId,
    });
  });

  it("does nothing to a Ticket that isn't closed", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();

    expect(await reopenTicket({ db: db(), ticketId, operatorId, now: later })).toEqual({
      changed: false,
      why: "not_closed",
    });
    expect(await statusOf(ticketId)).toMatchObject({ status: "processing" });
  });
});

describe("a new customer Message", () => {
  it("moves a closed Ticket back to processing as an ingestion change", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();
    await closeTicket({ db: db(), ticketId, operatorId, now });
    const thread = await getTicketThread({ db: db(), ticketId });

    const followUp = await ingestMessage({
      db: db(),
      inbox: { address: "support@demo-store.test" },
      now: later,
      message: {
        gmailMessageId: `follow-up-${ticketId}`,
        gmailThreadId: `thread-${messageCount}`,
        labels: ["INBOX"],
        from: { address: "grace@demo-store.test", name: "Grace Lee" },
        internalDate: later,
        rfcMessageId: `<follow-up-${ticketId}@demo-store.test>`,
        references: null,
        subject: "Re: Damaged mug",
        text: "Still waiting on a replacement.",
        attachmentCount: 0,
      },
    });

    expect(followUp).toMatchObject({ kind: "ingested", ticketId, newTicket: false });
    expect(thread?.ticket.status).toBe("closed");
    expect(await statusOf(ticketId)).toEqual({
      status: "processing",
      reasonCode: null,
      changedAt: later,
      changedBy: "ingestion",
      operatorId: null,
    });
  });
});
