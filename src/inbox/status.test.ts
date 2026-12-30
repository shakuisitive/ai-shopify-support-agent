import { describe, expect, it } from "vitest";
import type { TicketStatus } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "./ingest";
import { parsedMessage } from "./testing/parsed-message";
import { getTicketThread } from "./queries";
import { closeTicket, reopenTicket, transitionTicketStatus } from "./status";
import { createOperator } from "../operators/operators";
import { TEST_PASSWORD_HASHING } from "../operators/testing";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const now = new Date("2026-12-26T09:00:00Z");
const later = new Date("2026-12-26T09:30:00Z");

let messageCount = 0;
const threadOfTicket = new Map<string, string>();

/** A Ticket in `processing`, opened by a customer email. */
async function newTicket(): Promise<string> {
  messageCount += 1;
  const result = await ingestMessage({
    db: db(),
    inbox: { address: "support@demo-store.test" },
    bodyMaxChars: 8000,
    onActivity: ignoreActivity,
    now,
    message: parsedMessage({
      gmailMessageId: `msg-${messageCount}`,
      gmailThreadId: `thread-${messageCount}`,
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: now,
      rfcMessageId: `<msg-${messageCount}@demo-store.test>`,
      subject: "Damaged mug",
      text: "My mug arrived broken.",
    }),
  });
  if (result.kind !== "ingested") throw new Error(`expected a Ticket, got ${result.kind}`);
  threadOfTicket.set(result.ticketId, `thread-${messageCount}`);
  return result.ticketId;
}

/** The customer writes again in the Ticket's thread, a few minutes after it was opened. */
async function customerWrites(ticketId: string, text: string): Promise<void> {
  messageCount += 1;
  const at = new Date(now.getTime() + 5 * 60_000);
  const result = await ingestMessage({
    db: db(),
    inbox: { address: "support@demo-store.test" },
    bodyMaxChars: 8000,
    onActivity: ignoreActivity,
    now: at,
    message: parsedMessage({
      gmailMessageId: `msg-${messageCount}`,
      gmailThreadId: threadOfTicket.get(ticketId)!,
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: at,
      rfcMessageId: `<msg-${messageCount}@demo-store.test>`,
      subject: "Re: Damaged mug",
      text,
    }),
  });
  if (result.kind !== "ingested" || result.ticketId !== ticketId) throw new Error("the follow-up didn't reach the Ticket");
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

  // The allowed moves, written out by hand rather than read from the code under test.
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

  it.each(allowed)("records %s → %s once in the audit trail, with the actor, Reason code and time", async (from, to) => {
    const ticketId = await ticketIn(from);
    const before = await auditTrailForTicket({ db: db(), ticketId });

    await transitionTicketStatus({
      db: db(),
      ticketId,
      from,
      to,
      reasonCode: to === "needs_operator" ? "action_failed" : undefined,
      actor: { by: "sweep" },
      now: later,
    });

    const after = await auditTrailForTicket({ db: db(), ticketId });
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length)).toEqual([
      expect.objectContaining({
        kind: "ticket_status",
        ticketId,
        at: later,
        actor: "sweep",
        operator: null,
        fromState: from,
        toState: to,
        reasonCode: to === "needs_operator" ? "action_failed" : null,
        runId: null,
        actionId: null,
      }),
    ]);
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

describe("closeTicket", () => {
  it("closes the Ticket and stores the Operator who closed it and when", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("answered");

    expect(await closeTicket({ db: db(), ticketId, from: "answered", operatorId, now: later })).toEqual({
      changed: true,
    });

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
    const ticketId = await ticketIn("executing");

    expect(await closeTicket({ db: db(), ticketId, from: "executing", operatorId, now: later })).toEqual({
      changed: false,
      why: "executing",
    });
    expect(await statusOf(ticketId)).toMatchObject({ status: "executing", changedBy: "routing_rules" });
  });

  it("gives one change and one no-op when two Operators both close the same Ticket", async () => {
    const first = await newOperator();
    const second = await newOperator("ivan@demo-store.test", "Ivan Petrov");
    const ticketId = await ticketIn("awaiting_approval");

    const results = await Promise.all([
      closeTicket({ db: db(), ticketId, from: "awaiting_approval", operatorId: first, now: later }),
      closeTicket({ db: db(), ticketId, from: "awaiting_approval", operatorId: second, now: later }),
    ]);

    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(results.filter((r) => !r.changed)).toEqual([{ changed: false, why: "changed_since_seen" }]);
    expect(await statusOf(ticketId)).toMatchObject({ status: "closed" });
  });

  it("does nothing to a Ticket that is already closed", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("closed");

    expect(await closeTicket({ db: db(), ticketId, from: "closed", operatorId, now: later })).toEqual({
      changed: false,
      why: "already_closed",
    });
    expect(await statusOf(ticketId)).toMatchObject({ changedBy: "routing_rules", operatorId: null });
  });

  it("changes nothing when a customer wrote after the Operator saw the Ticket answered", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("answered");
    await customerWrites(ticketId, "Actually, one more question.");

    expect(await closeTicket({ db: db(), ticketId, from: "answered", operatorId, now: later })).toEqual({
      changed: false,
      why: "changed_since_seen",
    });

    const thread = await getTicketThread({ db: db(), ticketId });
    expect(thread?.ticket.status).toBe("processing");
    expect(thread?.messages.at(-1)).toMatchObject({ newContent: "Actually, one more question.", processedAt: null });
  });

  it("reports an unknown Ticket", async () => {
    const operatorId = await newOperator();

    expect(
      await closeTicket({
        db: db(),
        ticketId: "0190b4a0-0000-7000-8000-000000000000",
        from: "answered",
        operatorId,
        now: later,
      }),
    ).toEqual({ changed: false, why: "unknown_ticket" });
  });
});

describe("reopenTicket", () => {
  it("puts a closed Ticket in needs_operator with the reopened code and the Operator who reopened it", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("closed");

    expect(await reopenTicket({ db: db(), ticketId, from: "closed", operatorId, now: later })).toEqual({
      changed: true,
    });

    expect(await statusOf(ticketId)).toEqual({
      status: "needs_operator",
      reasonCode: "reopened",
      changedAt: later,
      changedBy: "operator",
      operatorId,
    });
  });

  it("does nothing to a Ticket the Operator didn't see closed", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();

    expect(await reopenTicket({ db: db(), ticketId, from: "processing", operatorId, now: later })).toEqual({
      changed: false,
      why: "not_closed",
    });
    expect(await statusOf(ticketId)).toMatchObject({ status: "processing" });
  });

  it("changes nothing when a customer wrote after the Operator saw the Ticket closed", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("closed");
    await customerWrites(ticketId, "Sorry, it's broken again.");

    expect(await reopenTicket({ db: db(), ticketId, from: "closed", operatorId, now: later })).toEqual({
      changed: false,
      why: "changed_since_seen",
    });
    expect(await statusOf(ticketId)).toMatchObject({ status: "processing", changedBy: "ingestion" });
  });

  it("reports an unknown Ticket", async () => {
    const operatorId = await newOperator();

    expect(
      await reopenTicket({
        db: db(),
        ticketId: "0190b4a0-0000-7000-8000-000000000000",
        from: "closed",
        operatorId,
        now: later,
      }),
    ).toEqual({ changed: false, why: "unknown_ticket" });
  });
});

describe("a new customer Message", () => {
  it("moves a closed Ticket back to processing as an ingestion change", async () => {
    const operatorId = await newOperator();
    const ticketId = await newTicket();
    await closeTicket({ db: db(), ticketId, from: "processing", operatorId, now });
    const thread = await getTicketThread({ db: db(), ticketId });

    const followUp = await ingestMessage({
      db: db(),
      inbox: { address: "support@demo-store.test" },
      bodyMaxChars: 8000,
      onActivity: ignoreActivity,
      now: later,
      message: parsedMessage({
        gmailMessageId: `follow-up-${ticketId}`,
        gmailThreadId: `thread-${messageCount}`,
        from: { address: "grace@demo-store.test", name: "Grace Lee" },
        internalDate: later,
        rfcMessageId: `<follow-up-${ticketId}@demo-store.test>`,
        subject: "Re: Damaged mug",
        text: "Still waiting on a replacement.",
      }),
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

describe("the audit trail of an Operator's Close and Reopen", () => {
  it("names the Operator who closed the Ticket", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("answered");

    await closeTicket({ db: db(), ticketId, from: "answered", operatorId, now: later });

    expect((await auditTrailForTicket({ db: db(), ticketId })).at(-1)).toMatchObject({
      kind: "ticket_status",
      at: later,
      actor: "operator",
      operator: { id: operatorId, name: "Hana Kim" },
      fromState: "answered",
      toState: "closed",
      reasonCode: null,
    });
  });

  it("names the Operator who reopened the Ticket, with the reopened code", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("closed");

    await reopenTicket({ db: db(), ticketId, from: "closed", operatorId, now: later });

    expect((await auditTrailForTicket({ db: db(), ticketId })).at(-1)).toMatchObject({
      kind: "ticket_status",
      at: later,
      actor: "operator",
      operator: { id: operatorId, name: "Hana Kim" },
      fromState: "closed",
      toState: "needs_operator",
      reasonCode: "reopened",
    });
  });

  it("records one Close when two Operators both close the same Ticket", async () => {
    const first = await newOperator();
    const second = await newOperator("ivan@demo-store.test", "Ivan Petrov");
    const ticketId = await ticketIn("awaiting_approval");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    // PGlite runs these one after the other, so this checks that the second Close finds the Ticket
    // moved on; Postgres's row lock gives the same result when they truly overlap.
    await Promise.all([
      closeTicket({ db: db(), ticketId, from: "awaiting_approval", operatorId: first, now: later }),
      closeTicket({ db: db(), ticketId, from: "awaiting_approval", operatorId: second, now: later }),
    ]);

    const added = (await auditTrailForTicket({ db: db(), ticketId })).slice(before.length);
    expect(added).toEqual([expect.objectContaining({ fromState: "awaiting_approval", toState: "closed" })]);
  });
});

describe("a status change that does not happen", () => {
  it.each([
    ["a move the table refuses", { from: "answered", to: "executing" }],
    ["needs_operator without a Reason code", { from: "answered", to: "needs_operator" }],
    ["a Ticket that has moved on from the expected status", { from: "awaiting_approval", to: "closed" }],
    ["a move to the status the Ticket is already in", { from: "answered", to: "answered" }],
  ] as const)("adds nothing to the audit trail: %s", async (_case, { from, to }) => {
    const ticketId = await ticketIn("answered");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    const result = await transitionTicketStatus({ db: db(), ticketId, from, to, actor: { by: "executor" }, now: later });

    expect(result.changed).toBe(false);
    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });

  it("adds nothing when an Operator closes a Ticket that is already closed", async () => {
    const operatorId = await newOperator();
    const ticketId = await ticketIn("closed");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    await closeTicket({ db: db(), ticketId, from: "closed", operatorId, now: later });

    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });

  it("leaves no entry when the caller's transaction rolls back the status change", async () => {
    const ticketId = await ticketIn("answered");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    await expect(
      db().transaction(async (tx) => {
        const moved = await transitionTicketStatus({
          db: tx,
          ticketId,
          from: "answered",
          to: "closed",
          actor: { by: "sweep" },
          now: later,
        });
        expect(moved).toEqual({ changed: true });
        throw new Error("a later write in the same transaction failed");
      }),
    ).rejects.toThrow("a later write in the same transaction failed");

    expect(await statusOf(ticketId)).toMatchObject({ status: "answered", changedAt: now });
    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });

  it("keeps the old status when its audit entry cannot be written", async () => {
    const ticketId = await ticketIn("answered");
    const before = await auditTrailForTicket({ db: db(), ticketId });

    await expect(
      transitionTicketStatus({
        db: db(),
        ticketId,
        from: "answered",
        to: "needs_operator",
        // Not a Reason code, so the audit entry is refused after the status row was updated.
        reasonCode: "not_a_reason_code" as never,
        actor: { by: "sweep" },
        now: later,
      }),
    ).rejects.toThrow();

    expect(await statusOf(ticketId)).toMatchObject({ status: "answered", changedAt: now });
    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });
});

describe("the audit trail of ingestion's status changes", () => {
  it("records a new Ticket opening in processing, by ingestion", async () => {
    const ticketId = await newTicket();

    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual([
      expect.objectContaining({
        kind: "ticket_status",
        at: now,
        actor: "ingestion",
        operator: null,
        fromState: null,
        toState: "processing",
        reasonCode: null,
      }),
    ]);
  });

  it("records a customer's follow-up moving the Ticket back to processing", async () => {
    const ticketId = await ticketIn("answered");

    await customerWrites(ticketId, "One more thing.");

    expect((await auditTrailForTicket({ db: db(), ticketId })).at(-1)).toMatchObject({
      kind: "ticket_status",
      actor: "ingestion",
      fromState: "answered",
      toState: "processing",
    });
  });

  it("records an Operator's reply from Gmail marking the Ticket answered, by ingestion", async () => {
    const ticketId = await ticketIn("needs_operator");
    messageCount += 1;

    const reply = await ingestMessage({
      db: db(),
      inbox: { address: "support@demo-store.test" },
      bodyMaxChars: 8000,
      onActivity: ignoreActivity,
      now: later,
      message: parsedMessage({
        gmailMessageId: `msg-${messageCount}`,
        gmailThreadId: threadOfTicket.get(ticketId)!,
        labels: ["SENT"],
        from: { address: "support@demo-store.test", name: "Demo Store" },
        internalDate: later,
        subject: "Re: Damaged mug",
        text: "A new mug is on its way.",
      }),
    });

    expect(reply).toMatchObject({ kind: "ingested", direction: "outbound", ticketId });
    expect((await auditTrailForTicket({ db: db(), ticketId })).at(-1)).toMatchObject({
      kind: "ticket_status",
      at: later,
      actor: "ingestion",
      operator: null,
      fromState: "needs_operator",
      toState: "answered",
      reasonCode: null,
    });
  });

  it("adds nothing for a follow-up to a Ticket already in processing", async () => {
    const ticketId = await newTicket();
    const before = await auditTrailForTicket({ db: db(), ticketId });

    await customerWrites(ticketId, "Any news?");

    expect(await auditTrailForTicket({ db: db(), ticketId })).toEqual(before);
  });
});
