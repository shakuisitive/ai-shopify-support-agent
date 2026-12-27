import { randomUUIDv7 } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AgentResult } from "../agent/result";
import type { TicketInput } from "../agent/ticket-input";
import { priceTable } from "../config/prices";
import { actions, messages, runs, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "../inbox/ingest";
import { transitionTicketStatus } from "../inbox/status";
import { parsedMessage } from "../inbox/testing/parsed-message";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { getRun } from "../ledger/runs";
import { buildCancelOrder, buildSendReply } from "../store/actions";
import { processTicket, type ProcessTicketDeps } from "./process-ticket";
import { recordingJobs } from "./testing/recording-jobs";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const ORDER = "gid://shopify/Order/5002";

const draft = { reply: "Your order #5002 shipped yesterday.", citedSectionIds: ["shipping"], rationale: "It has tracking." };

/** A canned Run result; `actions` gets the Ticket id so payloads can name it. */
function result(over: Partial<AgentResult> = {}): AgentResult {
  return {
    intents: ["order_status"],
    confidence: 0.94,
    extracted: null,
    flags: [],
    route: "auto",
    reasonCodes: [],
    snapshot: null,
    draft,
    toolCalls: [],
    toolResults: [],
    actions: [],
    modelCalls: [],
    thresholdSides: null,
    retryable: false,
    outcome: "completed",
    ...over,
  };
}

let messageCount = 0;

/** A customer email on `thread`; returns its Ticket and Message ids. */
async function customerWrites(thread: string, when = T0): Promise<{ ticketId: string; messageId: string }> {
  messageCount += 1;
  const ingested = await ingestMessage({
    db: db(),
    inbox: { address: "support@demo-store.test" },
    bodyMaxChars: 8000,
    now: when,
    message: parsedMessage({
      gmailMessageId: `process-msg-${messageCount}`,
      gmailThreadId: thread,
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: when,
      subject: "Where is my order?",
      text: "Has order #5002 shipped?",
    }),
  });
  if (ingested.kind !== "ingested") throw new Error(`expected a stored Message, got ${ingested.kind}`);
  return { ticketId: ingested.ticketId, messageId: ingested.messageId };
}

/** Deps around a fake agent; records what the agent was asked and every log line. */
function depsWith(agent: (ticket: TicketInput) => Promise<AgentResult>, jobs = recordingJobs()) {
  const asked: TicketInput[] = [];
  const logged: string[] = [];
  let tick = 0;
  const deps: ProcessTicketDeps = {
    db: db(),
    agent: async (ticket) => {
      asked.push(ticket);
      return agent(ticket);
    },
    now: () => at(tick++),
    newId: () => randomUUIDv7(),
    prices: priceTable,
    jobs: jobs.jobs,
    log: (line) => logged.push(line),
  };
  return { deps, asked, logged, sent: jobs.sent };
}

const canned = (build: (ticketId: string) => AgentResult) => async (ticket: TicketInput) => build(ticket.ticketId);

async function ticketRow(ticketId: string) {
  const [row] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
  if (!row) throw new Error(`no Ticket ${ticketId}`);
  return row;
}

async function actionsOf(runId: string) {
  return db().select().from(actions).where(eq(actions.runId, runId)).orderBy(asc(actions.seq));
}

async function ranRunId(outcome: Awaited<ReturnType<typeof processTicket>>): Promise<string> {
  if (outcome.kind !== "ran") throw new Error(`expected a Run, got ${outcome.kind}`);
  return outcome.runId;
}

describe("processTicket", () => {
  it.each(["01900000-0000-7000-8000-0000000000ff", "not-a-ticket"])(
    "logs one line and completes for the unknown Ticket %s, recording no Run",
    async (ticketId) => {
      const { deps, asked, logged } = depsWith(canned(() => result()));

      await expect(processTicket({ ticketId, deps })).resolves.toEqual({ kind: "unknown_ticket" });

      expect(asked).toEqual([]);
      expect(await db().select().from(runs)).toEqual([]);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain(ticketId);
    },
  );

  it("completes without calling the agent when every customer Message has been handled", async () => {
    const { ticketId } = await customerWrites("thread-handled");
    const { deps, asked } = depsWith(canned(() => result({ route: "approval", reasonCodes: ["low_confidence"] })));
    await processTicket({ ticketId, deps });

    await expect(processTicket({ ticketId, deps })).resolves.toEqual({ kind: "no_work" });
    expect(asked).toHaveLength(1);
  });

  it("marks only the Messages it read before the agent ran, so a later one stays for the next Run", async () => {
    const first = await customerWrites("thread-mid-run");
    let later: { messageId: string } | undefined;
    const { deps } = depsWith(async () => {
      later = await customerWrites("thread-mid-run", at(30));
      return result({ route: "escalate", reasonCodes: ["other_intent"], draft: null, intents: ["other"] });
    });

    const runId = await ranRunId(await processTicket({ ticketId: first.ticketId, deps }));

    const rows = await db().select().from(messages).where(eq(messages.ticketId, first.ticketId)).orderBy(asc(messages.internalDate));
    expect(rows.map((m) => ({ id: m.id, processedByRunId: m.processedByRunId }))).toEqual([
      { id: first.messageId, processedByRunId: runId },
      { id: later!.messageId, processedByRunId: null },
    ]);
  });

  it("stores an Approval Run's Actions awaiting approval and moves the Ticket to awaiting approval", async () => {
    const { ticketId } = await customerWrites("thread-approval");
    const ids = { cancel: randomUUIDv7(), reply: randomUUIDv7() };
    const { deps, sent } = depsWith(
      canned((t) =>
        result({
          intents: ["cancel_order"],
          route: "approval",
          reasonCodes: ["mutating_action"],
          actions: [
            buildCancelOrder({ actionId: ids.cancel, ticketId: t, orderId: ORDER, refund: true }),
            buildSendReply({ actionId: ids.reply, ticketId: t, text: draft.reply }),
          ],
        }),
      ),
    );

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect((await actionsOf(runId)).map((a) => ({ id: a.id, kind: a.kind, state: a.state }))).toEqual([
      { id: ids.cancel, kind: "cancel_order", state: "awaiting_approval" },
      { id: ids.reply, kind: "send_reply", state: "awaiting_approval" },
    ]);
    expect((await ticketRow(ticketId)).status).toBe("awaiting_approval");
    expect(sent).toEqual([]);

    // Entries written at the same instant have no set order between them.
    const trail = await auditTrailForTicket({ db: db(), ticketId });
    const creations = trail
      .filter((e) => e.kind === "action_state")
      .map((e) => ({ actionId: e.actionId, actor: e.actor, to: e.toState }));
    expect(creations).toHaveLength(2);
    expect(creations).toEqual(expect.arrayContaining([
      { actionId: ids.cancel, actor: "routing_rules", to: "awaiting_approval" },
      { actionId: ids.reply, actor: "routing_rules", to: "awaiting_approval" },
    ]));
  });

  it("stores an Auto Run's Actions approved, moves the Ticket to executing and then sends executeRun", async () => {
    const { ticketId } = await customerWrites("thread-auto");
    const replyId = randomUUIDv7();
    const { deps, sent } = depsWith(
      canned((t) => result({ actions: [buildSendReply({ actionId: replyId, ticketId: t, text: draft.reply })] })),
    );

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect((await actionsOf(runId)).map((a) => ({ id: a.id, state: a.state }))).toEqual([{ id: replyId, state: "approved" }]);
    expect((await ticketRow(ticketId)).status).toBe("executing");
    expect(sent).toEqual([{ name: "executeRun", runId }]);
    const creation = (await auditTrailForTicket({ db: db(), ticketId })).find((e) => e.kind === "action_state");
    expect(creation).toMatchObject({ actionId: replyId, actor: "routing_rules", fromState: null, toState: "approved" });
  });

  it("sends executeRun only after the Run commits, so a lost send keeps the Run, its Actions and the new status", async () => {
    const { ticketId } = await customerWrites("thread-lost-send");
    const { deps, logged } = depsWith(canned(() => result()), recordingJobs({ failing: true }));

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect(await getRun({ db: db(), runId })).not.toBeNull();
    expect((await actionsOf(runId)).map((a) => a.state)).toEqual(["approved"]);
    expect((await ticketRow(ticketId)).status).toBe("executing");
    expect(logged.some((line) => line.includes(runId))).toBe(true);
  });

  it("sends no executeRun for an Auto Run whose Ticket was answered while the agent ran, as it stored no Actions", async () => {
    const { ticketId } = await customerWrites("thread-answered-mid-run");
    const { deps, sent } = depsWith(async () => {
      await transitionTicketStatus({ db: db(), ticketId, from: "processing", to: "answered", actor: { by: "ingestion" }, now: at(30) });
      return result();
    });

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect(await actionsOf(runId)).toEqual([]);
    expect((await ticketRow(ticketId)).status).toBe("answered");
    expect(sent).toEqual([]);
  });

  it("hands an Escalate Run to the Operator with its first Reason code, keeping the Draft as the suggestion", async () => {
    const { ticketId } = await customerWrites("thread-escalate");
    const { deps, sent } = depsWith(
      canned(() => result({ route: "escalate", reasonCodes: ["chargeback_threat", "upset_customer"], flags: ["chargeback"] })),
    );

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect(await actionsOf(runId)).toEqual([]);
    expect((await getRun({ db: db(), runId }))?.reply).toBe(draft.reply);
    expect(await ticketRow(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "chargeback_threat" });
    expect(sent).toEqual([]);
  });

  it.each(["auto", "approval"] as const)("gives a reply-only %s Run one send_reply from its Draft", async (route) => {
    const { ticketId } = await customerWrites(`thread-reply-only-${route}`);
    const { deps } = depsWith(canned(() => result({ route, reasonCodes: route === "approval" ? ["low_confidence"] : [] })));

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    const stored = await actionsOf(runId);
    expect(stored.map((a) => ({ kind: a.kind, seq: a.seq, ticketId: a.ticketId }))).toEqual([
      { kind: "send_reply", seq: 1, ticketId },
    ]);
    expect(JSON.parse(stored[0]!.payload)).toMatchObject({ actionId: stored[0]!.id, variables: { text: draft.reply } });
  });

  it.each(["auto", "approval"] as const)("escalates a %s Route with no Draft as a failed Draft", async (route) => {
    const { ticketId } = await customerWrites(`thread-no-draft-${route}`);
    const { deps, sent } = depsWith(canned(() => result({ route, draft: null })));

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect(await actionsOf(runId)).toEqual([]);
    expect(await getRun({ db: db(), runId })).toMatchObject({ route: "escalate", reasonCodes: ["draft_failed"] });
    expect(await ticketRow(ticketId)).toMatchObject({ status: "needs_operator", statusReasonCode: "draft_failed" });
    expect(sent).toEqual([]);
  });

  it("moves the Ticket only through status changes that each leave an audit entry by the routing rules", async () => {
    const approval = await customerWrites("thread-audit-approval");
    const escalate = await customerWrites("thread-audit-escalate");
    await processTicket({
      ticketId: approval.ticketId,
      deps: depsWith(canned(() => result({ route: "approval", reasonCodes: ["low_confidence"] }))).deps,
    });
    await processTicket({
      ticketId: escalate.ticketId,
      deps: depsWith(canned(() => result({ route: "escalate", reasonCodes: ["legal_threat"] }))).deps,
    });

    const statusMoves = async (ticketId: string) =>
      (await auditTrailForTicket({ db: db(), ticketId }))
        .filter((e) => e.kind === "ticket_status")
        .map((e) => ({ from: e.fromState, to: e.toState, actor: e.actor, reasonCode: e.reasonCode }));
    expect(await statusMoves(approval.ticketId)).toEqual([
      { from: null, to: "processing", actor: "ingestion", reasonCode: null },
      { from: "processing", to: "awaiting_approval", actor: "routing_rules", reasonCode: null },
    ]);
    expect(await statusMoves(escalate.ticketId)).toEqual([
      { from: null, to: "processing", actor: "ingestion", reasonCode: null },
      { from: "processing", to: "needs_operator", actor: "routing_rules", reasonCode: "legal_threat" },
    ]);
  });
});
