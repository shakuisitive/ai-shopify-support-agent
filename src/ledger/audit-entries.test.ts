import { describe, expect, it } from "vitest";
import { operators, runs, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { addActionRows } from "../approval/testing/action-rows";
import { deactivateOperator } from "../operators/operators";
import { appendAuditEntry, auditTrailForTicket } from "./audit-entries";

const db = useTestDb();

const TICKET = "01900000-0000-7000-8000-0000000000a1";
const OTHER_TICKET = "01900000-0000-7000-8000-0000000000a2";
const ACTION = "01900000-0000-7000-8000-0000000000c1";
const T0 = new Date("2026-12-26T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

async function addTicket(id = TICKET) {
  await db().insert(tickets).values({
    id,
    gmailThreadId: `thread-${id}`,
    subject: "Where is my order?",
    customerEmail: "dana@demo-store.test",
    createdAt: T0,
    status: "processing",
    statusChangedAt: T0,
    statusChangedBy: "ingestion",
    lastMessageAt: T0,
  });
}

async function addOperator(name: string, email: string): Promise<string> {
  const [row] = await db()
    .insert(operators)
    .values({ name, email, passwordHash: "not-a-real-hash" })
    .returning({ id: operators.id });
  return row!.id;
}

async function addRun(): Promise<string> {
  const id = "01900000-0000-7000-8000-0000000000b1";
  await db().insert(runs).values({
    id,
    ticketId: TICKET,
    attempt: 1,
    startedAt: T0,
    finishedAt: T0,
    outcome: "completed",
    retryable: false,
    intents: ["order_status"],
    flags: [],
    route: "approval",
    reasonCodes: [],
    citedSectionIds: [],
    toolCalls: [],
    costMicros: 0,
  });
  return id;
}

describe("appendAuditEntry and auditTrailForTicket", () => {
  it("reads an Operator's approval back with the Operator's name", async () => {
    await addTicket();
    await addActionRows(db(), { ticketId: TICKET, runId: await addRun(), ids: [ACTION] });
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");

    await appendAuditEntry({
      db: db(),
      entry: {
        kind: "action_state",
        at: at(5),
        ticketId: TICKET,
        actionId: ACTION,
        actor: "operator",
        operatorId,
        fromState: "awaiting_approval",
        toState: "approved",
      },
    });

    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([
      expect.objectContaining({
        kind: "action_state",
        at: at(5),
        ticketId: TICKET,
        runId: null,
        actionId: ACTION,
        relatedActionId: null,
        actor: "operator",
        operator: { id: operatorId, name: "Sam Rivera" },
        fromState: "awaiting_approval",
        toState: "approved",
        reasonCode: null,
        note: null,
        detail: null,
        traceId: null,
      }),
    ]);
  });

  it("refuses an operator entry that names no Operator, and writes nothing", async () => {
    await addTicket();
    await expect(
      appendAuditEntry({
        db: db(),
        entry: { kind: "action_state", at: at(1), ticketId: TICKET, actionId: ACTION, actor: "operator", fromState: "awaiting_approval", toState: "rejected" },
      }),
    ).rejects.toThrow(/must name the Operator/);
    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([]);
  });

  it("refuses a system actor's entry that names an Operator", async () => {
    await addTicket();
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    await expect(
      appendAuditEntry({
        db: db(),
        entry: { kind: "action_state", at: at(1), ticketId: TICKET, actionId: ACTION, actor: "executor", operatorId, fromState: "approved", toState: "executing" },
      }),
    ).rejects.toThrow(/must not name an Operator/);
    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([]);
  });

  it("accepts an Action's creation as awaiting approval or approved, and refuses one that starts anywhere else", async () => {
    await addTicket();
    await addActionRows(db(), { ticketId: TICKET, runId: await addRun(), ids: ["01900000-0000-7000-8000-0000000000c1", "01900000-0000-7000-8000-0000000000c2"] });
    const create = (actionId: string, toState: "awaiting_approval" | "approved" | "executing") =>
      appendAuditEntry({
        db: db(),
        entry: { kind: "action_state", at: at(1), ticketId: TICKET, actionId, actor: "routing_rules", fromState: null, toState },
      });

    await create("01900000-0000-7000-8000-0000000000c1", "awaiting_approval");
    await create("01900000-0000-7000-8000-0000000000c2", "approved");
    await expect(create("01900000-0000-7000-8000-0000000000c3", "executing")).rejects.toThrow(/starts awaiting_approval or approved/);

    const trail = await auditTrailForTicket({ db: db(), ticketId: TICKET });
    expect(trail.map((e) => [e.fromState, e.toState])).toEqual([
      [null, "awaiting_approval"],
      [null, "approved"],
    ]);
  });

  it("checks Action entries against Action states and Ticket entries against Ticket statuses", async () => {
    await addTicket();
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    await expect(
      appendAuditEntry({
        db: db(),
        // @ts-expect-error `closed` is a Ticket status, not an Action state.
        entry: { kind: "action_state", at: at(1), ticketId: TICKET, actionId: ACTION, actor: "executor", fromState: "executing", toState: "closed" },
      }),
    ).rejects.toThrow();
    await expect(
      appendAuditEntry({
        db: db(),
        // @ts-expect-error `succeeded` is an Action state, not a Ticket status.
        entry: { kind: "ticket_status", at: at(1), ticketId: TICKET, actor: "executor", fromState: "executing", toState: "succeeded" },
      }),
    ).rejects.toThrow();
    await expect(
      appendAuditEntry({
        db: db(),
        // @ts-expect-error `admin` is not an actor.
        entry: { kind: "ticket_status", at: at(1), ticketId: TICKET, actor: "admin", fromState: "processing", toState: "closed" },
      }),
    ).rejects.toThrow();

    await appendAuditEntry({
      db: db(),
      entry: { kind: "ticket_status", at: at(2), ticketId: TICKET, actor: "operator", operatorId, fromState: "answered", toState: "closed" },
    });
    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([
      expect.objectContaining({ kind: "ticket_status", fromState: "answered", toState: "closed", actionId: null }),
    ]);
  });

  it("accepts a Ticket status entry with no from-status only for ingestion opening a Ticket in processing", async () => {
    await addTicket();
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    const opening = { kind: "ticket_status", at: at(1), ticketId: TICKET, fromState: null } as const;

    await expect(appendAuditEntry({ db: db(), entry: { ...opening, actor: "ingestion", toState: "closed" } })).rejects.toThrow();
    await expect(appendAuditEntry({ db: db(), entry: { ...opening, actor: "routing_rules", toState: "processing" } })).rejects.toThrow();
    await expect(
      appendAuditEntry({ db: db(), entry: { ...opening, actor: "operator", operatorId, toState: "processing" } }),
    ).rejects.toThrow();

    await appendAuditEntry({ db: db(), entry: { ...opening, actor: "ingestion", toState: "processing" } });
    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([
      expect.objectContaining({ kind: "ticket_status", actor: "ingestion", fromState: null, toState: "processing" }),
    ]);
  });

  it("keeps an outside call's result on an Action entry and refuses detail it does not know", async () => {
    await addTicket();
    await addActionRows(db(), { ticketId: TICKET, runId: await addRun(), ids: [ACTION] });
    const sent = (detail: Record<string, unknown>) =>
      appendAuditEntry({
        db: db(),
        entry: {
          kind: "action_state",
          at: at(1),
          ticketId: TICKET,
          actionId: ACTION,
          actor: "executor",
          fromState: "executing",
          toState: "succeeded",
          detail: detail as never,
          traceId: "trace-7",
        },
      });

    await expect(sent({ customerPassword: "hunter2" })).rejects.toThrow();
    await sent({ gmailMessageId: "msg-123" });

    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([
      expect.objectContaining({ toState: "succeeded", detail: { gmailMessageId: "msg-123" }, traceId: "trace-7" }),
    ]);
  });

  it("keeps an Operator's reject reason with the note, and refuses an unknown reason or one on any other move", async () => {
    await addTicket();
    await addActionRows(db(), { ticketId: TICKET, runId: await addRun(), ids: [ACTION] });
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    const moved = (toState: "rejected" | "approved", rejectReason: string) =>
      appendAuditEntry({
        db: db(),
        entry: {
          kind: "action_state",
          at: at(1),
          ticketId: TICKET,
          actionId: ACTION,
          actor: "operator",
          operatorId,
          fromState: "awaiting_approval",
          toState,
          note: "Customer asked for store credit instead",
          detail: { rejectReason: rejectReason as never },
        },
      });

    await expect(moved("rejected", "too_expensive")).rejects.toThrow();
    await expect(moved("approved", "other")).rejects.toThrow();
    await moved("rejected", "policy_disallows");

    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([
      expect.objectContaining({
        toState: "rejected",
        note: "Customer asked for store credit instead",
        detail: { rejectReason: "policy_disallows" },
      }),
    ]);
  });

  it("refuses detail on a Ticket status entry", async () => {
    await addTicket();
    await expect(
      appendAuditEntry({
        db: db(),
        // @ts-expect-error Ticket status entries carry no detail.
        entry: { kind: "ticket_status", at: at(1), ticketId: TICKET, actor: "ingestion", fromState: "answered", toState: "processing", detail: { gmailMessageId: "msg-1" } },
      }),
    ).rejects.toThrow();
  });

  it("links a retried send to the failed original, and refuses a retry that is not a new Action", async () => {
    await addTicket();
    await addActionRows(db(), { ticketId: TICKET, runId: await addRun(), ids: ["01900000-0000-7000-8000-0000000000c1", "01900000-0000-7000-8000-0000000000c2"] });
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    const failed = "01900000-0000-7000-8000-0000000000c1";
    const retry = "01900000-0000-7000-8000-0000000000c2";

    await expect(
      appendAuditEntry({
        db: db(),
        entry: { kind: "send_retried", at: at(1), ticketId: TICKET, actionId: failed, relatedActionId: failed, actor: "operator", operatorId, fromState: null, toState: "approved" },
      }),
    ).rejects.toThrow(/new Action/);
    await expect(
      appendAuditEntry({
        db: db(),
        entry: { kind: "send_retried", at: at(1), ticketId: TICKET, actionId: retry, relatedActionId: failed, actor: "operator", operatorId, fromState: null, toState: "executing" },
      }),
    ).rejects.toThrow(/starts awaiting_approval or approved/);
    await appendAuditEntry({
      db: db(),
      entry: { kind: "send_retried", at: at(2), ticketId: TICKET, actionId: retry, relatedActionId: failed, actor: "operator", operatorId, fromState: null, toState: "approved" },
    });

    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([
      expect.objectContaining({ kind: "send_retried", actionId: retry, relatedActionId: failed, operator: { id: operatorId, name: "Sam Rivera" } }),
    ]);
  });

  it("links a reply edit to the Run and the Action, and refuses one without the Run or one that changes the state", async () => {
    await addTicket();
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    const runId = await addRun();
    await addActionRows(db(), { ticketId: TICKET, runId, ids: [ACTION] });

    await expect(
      appendAuditEntry({
        db: db(),
        // @ts-expect-error A reply edit names its Run.
        entry: { kind: "reply_edited", at: at(1), ticketId: TICKET, actionId: ACTION, actor: "operator", operatorId, fromState: "awaiting_approval", toState: "awaiting_approval" },
      }),
    ).rejects.toThrow();
    await expect(
      appendAuditEntry({
        db: db(),
        entry: { kind: "reply_edited", at: at(1), ticketId: TICKET, runId, actionId: ACTION, actor: "operator", operatorId, fromState: "awaiting_approval", toState: "approved" },
      }),
    ).rejects.toThrow(/leaves the Action's state/);
    await appendAuditEntry({
      db: db(),
      entry: { kind: "reply_edited", at: at(2), ticketId: TICKET, runId, actionId: ACTION, actor: "operator", operatorId, fromState: "awaiting_approval", toState: "awaiting_approval" },
    });

    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([
      expect.objectContaining({ kind: "reply_edited", runId, actionId: ACTION }),
    ]);
  });

  it("returns a Ticket's entries oldest first, still naming a deactivated Operator, and none of another Ticket's", async () => {
    await addTicket();
    await addTicket(OTHER_TICKET);
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    const entry = (seconds: number, fromState: "processing" | "awaiting_approval", toState: "awaiting_approval" | "closed", ticketId = TICKET) =>
      appendAuditEntry({
        db: db(),
        entry: { kind: "ticket_status", at: at(seconds), ticketId, actor: "operator", operatorId, fromState, toState },
      });

    await entry(30, "awaiting_approval", "closed");
    await entry(10, "processing", "awaiting_approval");
    await entry(20, "processing", "awaiting_approval", OTHER_TICKET);
    await deactivateOperator({ db: db(), now: at(40), email: "sam@demo-store.test" });

    const trail = await auditTrailForTicket({ db: db(), ticketId: TICKET });
    expect(trail.map((e) => [e.at, e.toState, e.operator?.name])).toEqual([
      [at(10), "awaiting_approval", "Sam Rivera"],
      [at(30), "closed", "Sam Rivera"],
    ]);
  });

  it("refuses an entry naming an Action that was never stored, and writes nothing", async () => {
    await addTicket();
    const operatorId = await addOperator("Sam Rivera", "sam@demo-store.test");
    await addActionRows(db(), { ticketId: TICKET, runId: await addRun(), ids: ["01900000-0000-7000-8000-0000000000c1"] });

    await expect(
      appendAuditEntry({
        db: db(),
        entry: { kind: "action_state", at: at(1), ticketId: TICKET, actionId: "01900000-0000-7000-8000-0000000000c9", actor: "routing_rules", fromState: null, toState: "approved" },
      }),
    ).rejects.toThrow();
    await expect(
      appendAuditEntry({
        db: db(),
        entry: {
          kind: "send_retried",
          at: at(1),
          ticketId: TICKET,
          actionId: "01900000-0000-7000-8000-0000000000c1",
          relatedActionId: "01900000-0000-7000-8000-0000000000c9",
          actor: "operator",
          operatorId,
          fromState: null,
          toState: "approved",
        },
      }),
    ).rejects.toThrow();
    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([]);
  });

  it("returns nothing for an id that is not a Ticket id", async () => {
    expect(await auditTrailForTicket({ db: db(), ticketId: "not-a-ticket" })).toEqual([]);
  });

  it("leaves nothing when the transaction it was appended in rolls back", async () => {
    await addTicket();
    await addActionRows(db(), { ticketId: TICKET, runId: await addRun(), ids: [ACTION] });
    await expect(
      db().transaction(async (tx) => {
        await appendAuditEntry({
          db: tx,
          entry: { kind: "action_state", at: at(1), ticketId: TICKET, actionId: ACTION, actor: "routing_rules", fromState: null, toState: "approved" },
        });
        throw new Error("the change it recorded failed");
      }),
    ).rejects.toThrow("the change it recorded failed");

    expect(await auditTrailForTicket({ db: db(), ticketId: TICKET })).toEqual([]);
  });
});
