import { randomUUIDv7 } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AgentResult } from "../agent/result";
import type { TicketInput } from "../agent/ticket-input";
import { priceTable } from "../config/prices";
import { actions, messages, operators, runs, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "../inbox/ingest";
import { transitionTicketStatus } from "../inbox/status";
import { parsedMessage } from "../inbox/testing/parsed-message";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { getRun } from "../ledger/runs";
import { startTracing, untraced, type TraceSpan, type Tracing } from "../ledger/tracing";
import { buildCancelOrder, buildSendReply, serialisePayload } from "../store/actions";
import { createActions, moveAction } from "./actions";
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

/** Deps around a fake agent, its clock ticking a second per read from `fromSecond`; records what the agent was asked and every log line. */
function depsWith(agent: (ticket: TicketInput) => Promise<AgentResult>, jobs = recordingJobs(), fromSecond = 0, tracing: Tracing = untraced) {
  const asked: TicketInput[] = [];
  const logged: string[] = [];
  let tick = fromSecond;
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
    tracing,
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

/** An Auto Run on a new Ticket on `thread`, leaving its one reply `approved` and the Ticket `executing`. */
async function autoRunGoingOut(thread: string): Promise<{ ticketId: string; runId: string; replyId: string }> {
  const { ticketId } = await customerWrites(thread);
  const replyId = randomUUIDv7();
  const { deps } = depsWith(canned((t) => result({ actions: [buildSendReply({ actionId: replyId, ticketId: t, text: draft.reply })] })));
  const runId = await ranRunId(await processTicket({ ticketId, deps }));
  return { ticketId, runId, replyId };
}

const EXECUTOR = { by: "executor" } as const;

/** A new Operator, as the actor of their decisions. */
const anOperator = async () => {
  const [row] = await db()
    .insert(operators)
    .values({ email: `olive-${randomUUIDv7()}@demo-store.test`, name: "Olive Operator", passwordHash: "x" })
    .returning({ id: operators.id });
  return { by: "operator", operatorId: row!.id } as const;
};

describe("processTicket while the Ticket moves under it", () => {
  it.each(["approved", "executing"] as const)(
    "waits without calling the agent while an earlier Action is %s, sending itself again shortly",
    async (state) => {
      const earlier = await autoRunGoingOut(`thread-going-out-${state}`);
      if (state === "executing") {
        await moveAction({ db: db(), actionId: earlier.replyId, from: "approved", to: "executing", actor: EXECUTOR, now: at(5) });
      }
      await customerWrites(`thread-going-out-${state}`, at(10));
      const { deps, asked, sent } = depsWith(canned(() => result()));

      await expect(processTicket({ ticketId: earlier.ticketId, deps })).resolves.toEqual({ kind: "waiting_for_actions" });

      expect(asked).toEqual([]);
      expect((await db().select().from(runs).where(eq(runs.ticketId, earlier.ticketId))).map((r) => r.id)).toEqual([earlier.runId]);
      expect(sent).toEqual([{ name: "processTicket", ticketId: earlier.ticketId, startAfter: at(30) }]);
    },
  );
  it.each([
    ["auto", "approved"],
    ["approval", "awaiting_approval"],
  ] as const)(
    "withdraws the plan at once and keeps the Ticket processing when the customer wrote during a Run on the %s Route",
    async (route, createdIn) => {
      const first = await customerWrites(`thread-wrote-mid-${route}`);
      let later: { messageId: string } | undefined;
      const replyId = randomUUIDv7();
      const { deps, sent } = depsWith(async (ticket) => {
        later = await customerWrites(`thread-wrote-mid-${route}`, at(30));
        return result({
          route,
          reasonCodes: route === "approval" ? ["low_confidence"] : [],
          actions: [buildSendReply({ actionId: replyId, ticketId: ticket.ticketId, text: draft.reply })],
        });
      });

      const runId = await ranRunId(await processTicket({ ticketId: first.ticketId, deps }));

      expect(await getRun({ db: db(), runId })).not.toBeNull();
      expect((await actionsOf(runId)).map((a) => ({ id: a.id, state: a.state, withdrawnBecause: a.withdrawnBecause }))).toEqual([
        { id: replyId, state: "superseded", withdrawnBecause: "new_message" },
      ]);
      expect((await ticketRow(first.ticketId)).status).toBe("processing");
      const rows = await db().select().from(messages).where(eq(messages.ticketId, first.ticketId)).orderBy(asc(messages.internalDate));
      expect(rows.map((m) => ({ id: m.id, processedByRunId: m.processedByRunId }))).toEqual([
        { id: first.messageId, processedByRunId: runId },
        { id: later!.messageId, processedByRunId: null },
      ]);
      expect(sent).toEqual([{ name: "processTicket", ticketId: first.ticketId, startAfter: null }]);

      const moves = (await auditTrailForTicket({ db: db(), ticketId: first.ticketId }))
        .filter((e) => e.kind === "action_state")
        .map((e) => ({ from: e.fromState, to: e.toState, actor: e.actor }));
      expect(moves).toHaveLength(2);
      expect(moves).toEqual(expect.arrayContaining([
        { from: null, to: createdIn, actor: "routing_rules" },
        { from: createdIn, to: "superseded", actor: "routing_rules" },
      ]));
    },
  );

  it("leaves the Ticket processing with no plan when an Escalate Run finds the customer wrote during it", async () => {
    const first = await customerWrites("thread-wrote-mid-escalate");
    const { deps, sent } = depsWith(async () => {
      await customerWrites("thread-wrote-mid-escalate", at(30));
      return result({ route: "escalate", reasonCodes: ["legal_threat"] });
    });

    const runId = await ranRunId(await processTicket({ ticketId: first.ticketId, deps }));

    expect(await actionsOf(runId)).toEqual([]);
    expect((await ticketRow(first.ticketId)).status).toBe("processing");
    expect(sent).toEqual([{ name: "processTicket", ticketId: first.ticketId, startAfter: null }]);
  });
  it.each([
    {
      how: "an Operator closed it",
      status: "closed",
      move: async (ticketId: string) => {
        await transitionTicketStatus({ db: db(), ticketId, from: "processing", to: "closed", actor: await anOperator(), now: at(30) });
      },
    },
    {
      how: "an Operator answered it from Gmail",
      status: "answered",
      move: async () => {
        messageCount += 1;
        await ingestMessage({
          db: db(),
          inbox: { address: "support@demo-store.test" },
          bodyMaxChars: 8000,
          now: at(30),
          message: parsedMessage({
            gmailMessageId: `process-msg-${messageCount}`,
            gmailThreadId: "thread-left-mid-answered",
            from: { address: "support@demo-store.test", name: "Demo Store" },
            labels: ["SENT"],
            internalDate: at(30),
            subject: "Re: Where is my order?",
            text: "It shipped yesterday.",
          }),
        });
      },
    },
  ] as const)("records the Run with no plan and leaves the status alone when $how during the Run", async ({ status, move }) => {
    const first = await customerWrites(`thread-left-mid-${status}`);
    const { deps, sent } = depsWith(async (ticket) => {
      await move(ticket.ticketId);
      return result({ route: "approval", reasonCodes: ["low_confidence"] });
    });

    const runId = await ranRunId(await processTicket({ ticketId: first.ticketId, deps }));

    expect(await getRun({ db: db(), runId })).not.toBeNull();
    expect(await actionsOf(runId)).toEqual([]);
    expect((await ticketRow(first.ticketId)).status).toBe(status);
    const [read] = await db().select().from(messages).where(eq(messages.id, first.messageId));
    expect(read?.processedByRunId).toBe(runId);
    expect(sent).toEqual([]);
  });
});

/** The earlier Run's reply claimed, then ended `unknown` by the sweep or `failed` by the executor. */
async function earlierReplyEnded(thread: string, end: "unknown" | "failed") {
  const earlier = await autoRunGoingOut(thread);
  await moveAction({ db: db(), actionId: earlier.replyId, from: "approved", to: "executing", actor: EXECUTOR, now: at(5) });
  await moveAction({
    db: db(),
    actionId: earlier.replyId,
    from: "executing",
    to: end,
    actor: end === "unknown" ? { by: "sweep" } : EXECUTOR,
    now: at(6),
    changes: end === "failed" ? { failureText: "Recipient address rejected" } : undefined,
  });
  return earlier;
}

/** The customer writes again and an Auto Run with one reply handles it; returns the Run and its jobs. */
async function nextAutoRun(ticketId: string, thread: string, second: number) {
  await customerWrites(thread, at(second));
  const { deps, sent } = depsWith(
    canned((t) => result({ actions: [buildSendReply({ actionId: randomUUIDv7(), ticketId: t, text: draft.reply })] })),
    recordingJobs(),
    second + 1,
  );
  const runId = await ranRunId(await processTicket({ ticketId, deps }));
  return { runId, sent, states: (await actionsOf(runId)).map((a) => a.state), status: (await ticketRow(ticketId)).status };
}

describe("processTicket while an earlier Action is unsettled", () => {
  it.each(["unknown", "failed"] as const)(
    "holds an Auto Run for approval while an earlier reply is %s, sending no executeRun",
    async (end) => {
      const thread = `thread-unsettled-${end}`;
      const earlier = await earlierReplyEnded(thread, end);

      const next = await nextAutoRun(earlier.ticketId, thread, 10);

      expect(next.states).toEqual(["awaiting_approval"]);
      expect(next.status).toBe("awaiting_approval");
      expect(next.sent).toEqual([]);
      expect(await getRun({ db: db(), runId: next.runId })).toMatchObject({ route: "auto" });
    },
  );

  it("goes Auto again once an Operator says the unknown reply happened", async () => {
    const earlier = await earlierReplyEnded("thread-settled-happened", "unknown");
    await moveAction({ db: db(), actionId: earlier.replyId, from: "unknown", to: "succeeded", actor: await anOperator(), now: at(8) });

    const next = await nextAutoRun(earlier.ticketId, "thread-settled-happened", 10);

    expect(next.states).toEqual(["approved"]);
    expect(next.status).toBe("executing");
    expect(next.sent).toEqual([{ name: "executeRun", runId: next.runId }]);
  });

  it("goes Auto again once an Operator says the unknown reply didn't happen", async () => {
    const earlier = await earlierReplyEnded("thread-settled-not-happened", "unknown");
    await moveAction({ db: db(), actionId: earlier.replyId, from: "unknown", to: "failed", actor: await anOperator(), now: at(8) });

    const next = await nextAutoRun(earlier.ticketId, "thread-settled-not-happened", 10);

    expect(next.states).toEqual(["approved"]);
    expect(next.status).toBe("executing");
  });

  it("goes Auto again once a failed reply has been retried", async () => {
    const thread = "thread-retried";
    const earlier = await earlierReplyEnded(thread, "failed");
    const retryId = randomUUIDv7();
    await createActions({
      db: db(),
      runId: earlier.runId,
      actions: [{
        id: retryId,
        ticketId: earlier.ticketId,
        kind: "send_reply",
        seq: 2,
        payload: serialisePayload(buildSendReply({ actionId: retryId, ticketId: earlier.ticketId, text: draft.reply })),
        retryOfActionId: earlier.replyId,
      }],
      state: "approved",
      actor: await anOperator(),
      now: at(7),
    });
    await moveAction({ db: db(), actionId: retryId, from: "approved", to: "executing", actor: EXECUTOR, now: at(8) });
    await moveAction({ db: db(), actionId: retryId, from: "executing", to: "succeeded", actor: EXECUTOR, now: at(9), changes: { outsideRef: "gmail-sent-1" } });

    const next = await nextAutoRun(earlier.ticketId, thread, 10);

    expect(next.states).toEqual(["approved"]);
    expect(next.status).toBe("executing");
  });

  it("goes Auto again once an Operator has decided a later Run with the failure in view", async () => {
    const thread = "thread-decided-after-failure";
    const earlier = await earlierReplyEnded(thread, "failed");
    const held = await nextAutoRun(earlier.ticketId, thread, 10);
    const [heldReply] = await actionsOf(held.runId);
    await moveAction({ db: db(), actionId: heldReply!.id, from: "awaiting_approval", to: "approved", actor: await anOperator(), now: at(20) });
    await transitionTicketStatus({ db: db(), ticketId: earlier.ticketId, from: "awaiting_approval", to: "executing", actor: await anOperator(), now: at(20) });
    await moveAction({ db: db(), actionId: heldReply!.id, from: "approved", to: "executing", actor: EXECUTOR, now: at(21) });
    await moveAction({ db: db(), actionId: heldReply!.id, from: "executing", to: "succeeded", actor: EXECUTOR, now: at(22), changes: { outsideRef: "gmail-sent-2" } });

    const next = await nextAutoRun(earlier.ticketId, thread, 30);

    expect(next.states).toEqual(["approved"]);
    expect(next.status).toBe("executing");
  });

  it("still holds an Auto Run when the only Operator decision came before the failure", async () => {
    const thread = "thread-decided-before-failure";
    const { ticketId } = await customerWrites(thread);
    const replyId = randomUUIDv7();
    const { deps } = depsWith(canned((t) => result({ route: "approval", reasonCodes: ["low_confidence"], actions: [buildSendReply({ actionId: replyId, ticketId: t, text: draft.reply })] })));
    await processTicket({ ticketId, deps });
    await moveAction({ db: db(), actionId: replyId, from: "awaiting_approval", to: "approved", actor: await anOperator(), now: at(4) });
    await moveAction({ db: db(), actionId: replyId, from: "approved", to: "executing", actor: EXECUTOR, now: at(5) });
    await moveAction({ db: db(), actionId: replyId, from: "executing", to: "failed", actor: EXECUTOR, now: at(6), changes: { failureText: "Recipient address rejected" } });

    const next = await nextAutoRun(ticketId, thread, 10);

    expect(next.states).toEqual(["awaiting_approval"]);
    expect(next.status).toBe("awaiting_approval");
  });
});

const TRACE_ID = "0193f1c2-7a4b-7c3d-9e8f-0a1b2c3d4e5f";

/** Tracing on, through a stand-in for Laminar that reports `TRACE_ID` while a span is open and records each span. */
async function standInTracing(): Promise<{ tracing: Tracing; spans: TraceSpan[] }> {
  const spans: TraceSpan[] = [];
  let open = 0;
  const tracing = await startTracing(
    { LMNR_PROJECT_API_KEY: "test-project-key", LMNR_PROJECT_ID: "proj-1", frontendUrl: "https://laminar.example.test" },
    {
      start: async () => undefined,
      inSpan: async (span, work) => {
        spans.push(span);
        open += 1;
        try {
          return await work();
        } finally {
          open -= 1;
        }
      },
      traceId: () => (open > 0 ? TRACE_ID : null),
      stop: async () => undefined,
    },
    () => undefined,
  );
  return { tracing, spans };
}

describe("processTicket tracing", () => {
  it("runs the agent inside a trace in the Ticket's session and stores the trace id and link on the Run", async () => {
    const { ticketId } = await customerWrites("thread-traced");
    const { tracing, spans } = await standInTracing();
    const { deps } = depsWith(canned(() => result()), recordingJobs(), 0, tracing);

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect(spans).toEqual([{ sessionId: ticketId, name: "run" }]);
    const run = await getRun({ db: db(), runId });
    expect(run?.trace?.traceId).toBe(TRACE_ID);
    expect(run?.trace?.traceUrl).toContain(TRACE_ID);
  });

  it("records the Run with no trace when tracing is off", async () => {
    const { ticketId } = await customerWrites("thread-untraced");
    const { deps } = depsWith(canned(() => result()));

    const runId = await ranRunId(await processTicket({ ticketId, deps }));

    expect((await getRun({ db: db(), runId }))?.trace).toBeNull();
  });

  it("opens no trace when there is no work", async () => {
    const { ticketId } = await customerWrites("thread-traced-twice");
    const { tracing, spans } = await standInTracing();
    const { deps } = depsWith(canned(() => result()), recordingJobs(), 0, tracing);
    await processTicket({ ticketId, deps });

    await expect(processTicket({ ticketId, deps })).resolves.toEqual({ kind: "no_work" });

    expect(spans).toHaveLength(1);
  });
});
