import { randomUUIDv7 } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AgentResult } from "../agent/result";
import { priceTable } from "../config/prices";
import { actions, operators } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { ingestMessage } from "../inbox/ingest";
import { listTickets } from "../inbox/queries";
import { parsedMessage } from "../inbox/testing/parsed-message";
import { untraced } from "../ledger/tracing";
import { buildRefundOrder, buildSendReply } from "../store/actions";
import { parsePolicy } from "../store/policy/loader";
import { moveAction } from "./actions";
import { processTicket, type ProcessTicketDeps } from "./process-ticket";
import { runCard } from "./run-card";
import { recordingJobs } from "./testing/recording-jobs";
import { snapshotOf } from "./testing/snapshot";

const db = useTestDb();
const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const ORDER = "gid://shopify/Order/5002";
const EXECUTOR = { by: "executor" } as const;

const policy = parsePolicy("# Store policy\n\n## Refunds {#refunds}\n\nRefunds go back to the original payment method.\n");

/** A model call's usage as the AI SDK reports it, so the Run costs more than nothing. */
const USAGE = {
  inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
  raw: { input_tokens: 100, output_tokens: 20, cached_tokens: 20 },
};

const REFUND_REPLY = "Hi Grace, your refund of $36.00 for the two mugs is on its way.";

function result(over: Partial<AgentResult> = {}): AgentResult {
  return {
    intents: ["order_status"],
    confidence: 0.94,
    extracted: null,
    flags: [],
    route: "auto",
    reasonCodes: [],
    snapshot: null,
    draft: { reply: "Your order #5002 shipped yesterday.", citedSectionIds: [], rationale: "It has tracking." },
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

/** An Approval Run that refunds two mugs on order #5002 and tells Grace, citing one known and one missing section. */
function refundRun(ticketId: string): AgentResult {
  return result({
    intents: ["refund_request"],
    extracted: { orderNumbers: ["#5002"], lineItems: [{ title: "Ceramic Mug", quantity: 2 }], newAddress: null },
    route: "approval",
    reasonCodes: ["mutating_action"],
    snapshot: snapshotOf(),
    draft: { reply: REFUND_REPLY, citedSectionIds: ["refunds", "gone-section"], rationale: "Inside the window." },
    toolResults: [
      { toolName: "getOrderDetails", input: {}, output: { name: "#5002" } },
      { toolName: "getPolicySection", input: { id: "refunds" }, output: { id: "refunds", title: "Refunds", text: "..." } },
    ],
    actions: [
      buildRefundOrder({
        actionId: randomUUIDv7(),
        ticketId,
        orderId: ORDER,
        preview: {
          amount: { amount: "36.00", currencyCode: "USD" },
          refundLineItems: [{ lineItemId: "gid://shopify/LineItem/1", title: "Ceramic Mug", quantity: 2 }],
          transactions: [{ kind: "SUGGESTED_REFUND", gateway: "bogus", parentId: "gid://shopify/OrderTransaction/1", amount: { amount: "36.00", currencyCode: "USD" } }],
        },
      }),
      buildSendReply({ actionId: randomUUIDv7(), ticketId, text: REFUND_REPLY }),
    ],
    modelCalls: [{ role: "classify", modelId: "gpt-6-luna", attempt: 1, step: null, usage: USAGE, elapsedMs: 900 }],
  });
}

let messageCount = 0;

async function customerWrites(thread: string, when: Date): Promise<string> {
  messageCount += 1;
  const ingested = await ingestMessage({
    db: db(),
    inbox: { address: "support@demo-store.test" },
    bodyMaxChars: 8000,
    now: when,
    message: parsedMessage({
      gmailMessageId: `card-msg-${messageCount}`,
      gmailThreadId: thread,
      from: { address: "grace@demo-store.test", name: "Grace Lee" },
      internalDate: when,
      subject: "Refund please",
      text: "Please refund the two mugs on order #5002.",
    }),
  });
  if (ingested.kind !== "ingested") throw new Error(`expected a stored Message, got ${ingested.kind}`);
  return ingested.ticketId;
}

/** Runs processTicket on the Ticket with a canned result, its clock starting at `second`; returns the Run id. */
async function runWith(ticketId: string, build: (ticketId: string) => AgentResult, second: number): Promise<string> {
  let tick = second;
  const deps: ProcessTicketDeps = {
    db: db(),
    agent: async (ticket) => build(ticket.ticketId),
    now: () => at(tick++),
    newId: () => randomUUIDv7(),
    prices: priceTable,
    jobs: recordingJobs().jobs,
    tracing: untraced,
    spendCapMicros: null,
    retryDelaysSeconds: [60, 300],
    log: () => {},
  };
  const outcome = await processTicket({ ticketId, deps });
  if (outcome.kind !== "ran") throw new Error(`expected a Run, got ${outcome.kind}`);
  return outcome.runId;
}

async function actionsOf(runId: string) {
  return db().select().from(actions).where(eq(actions.runId, runId)).orderBy(asc(actions.seq));
}

const anOperator = async (name = "Olive Operator") => {
  const [row] = await db()
    .insert(operators)
    .values({ email: `olive-${randomUUIDv7()}@demo-store.test`, name, passwordHash: "x" })
    .returning({ id: operators.id });
  return { by: "operator", operatorId: row!.id } as const;
};

async function card(runId: string) {
  const found = await runCard({ db: db(), runId, policy });
  if (!found) throw new Error(`no card for Run ${runId}`);
  return found;
}

describe("runCard", () => {
  it("gathers an Approval Run's summary, plan, reply, evidence, cost and pending decision", async () => {
    const ticketId = await customerWrites("card-refund", at(0));
    const runId = await runWith(ticketId, refundRun, 10);

    const found = await card(runId);

    expect(found.run.id).toBe(runId);
    expect(found.ticket).toMatchObject({ id: ticketId, customerEmail: "grace@demo-store.test", waitingSince: at(0) });
    expect(found.summaryLine).toBe("Customer wants: refund for 2 × Ceramic Mug on order #5002 (confidence 0.94)");
    expect(found.firstName).toBe("Grace");
    expect(found.actions.map((a) => a.kind)).toEqual(["refund_order", "send_reply"]);
    expect(found.planSteps.map((s) => [s.number, s.title, s.details])).toEqual([
      [1, "Refund Ceramic Mug ×2, $36.00", ["Back to the original payment method", "No restock"]],
      [2, "Send the reply below to Grace", ["Only if step 1 succeeds"]],
    ]);
    expect(found.planSteps[0]?.exactCall).toBe(found.actions[0]?.payload);
    expect(found.reply).toBe(REFUND_REPLY);
    expect(found.snapshot?.name).toBe("#5002");
    expect(found.policySections).toEqual([
      { id: "refunds", title: "Refunds", text: "Refunds go back to the original payment method." },
      { id: "gone-section", title: null, text: null },
    ]);
    expect(found.checks.map((c) => c.id)).toContain("policy_allows");
    expect(found.checks.map((c) => c.id)).not.toContain("cited_sections_read");
    expect(found.toolCalls.map((c) => c.toolName)).toEqual(["getOrderDetails", "getPolicySection"]);
    expect(found.costMicros).toBeGreaterThan(0);
    expect(found.costMicros).toBe(found.run.costMicros);
    expect(found.traceUrl).toBeNull();
    // The fake clock ticks once per read: the Run starts at 10 and its Actions are created at 11.
    expect(found.decision).toEqual({ kind: "pending", since: at(11) });
    expect(found.unsettled).toEqual([]);
  });

  it("is null for an unknown or malformed Run id", async () => {
    expect(await runCard({ db: db(), runId: "01900000-0000-7000-8000-0000000000ff", policy })).toBeNull();
    expect(await runCard({ db: db(), runId: "not-a-run", policy })).toBeNull();
  });

  it("takes the first name from the Ticket when the Run read no order", async () => {
    const ticketId = await customerWrites("card-no-order", at(0));
    const runId = await runWith(ticketId, () => result({ intents: ["policy_question"], route: "approval", reasonCodes: ["low_confidence"] }), 10);

    const found = await card(runId);

    expect(found.firstName).toBe("Grace");
    expect(found.planSteps.map((s) => s.title)).toEqual(["Send the reply below to Grace"]);
  });

  it("names the Operator who approved and when, a deactivated one included", async () => {
    const ticketId = await customerWrites("card-approved", at(0));
    const runId = await runWith(ticketId, refundRun, 10);
    const operator = await anOperator("Petra Paused");
    for (const action of await actionsOf(runId)) {
      await moveAction({ db: db(), actionId: action.id, from: "awaiting_approval", to: "approved", actor: operator, now: at(30) });
    }
    await db().update(operators).set({ deactivatedAt: at(40) }).where(eq(operators.id, operator.operatorId));

    expect((await card(runId)).decision).toEqual({ kind: "approved", by: "Petra Paused", at: at(30) });
  });

  it("names the Operator who rejected and when", async () => {
    const ticketId = await customerWrites("card-rejected", at(0));
    const runId = await runWith(ticketId, refundRun, 10);
    const operator = await anOperator();
    for (const action of await actionsOf(runId)) {
      await moveAction({ db: db(), actionId: action.id, from: "awaiting_approval", to: "rejected", actor: operator, now: at(30) });
    }

    expect((await card(runId)).decision).toEqual({ kind: "rejected", by: "Olive Operator", at: at(30) });
  });

  it("says a plan withdrawn by new activity was withdrawn, and why", async () => {
    const ticketId = await customerWrites("card-withdrawn", at(0));
    const runId = await runWith(ticketId, refundRun, 10);
    for (const action of await actionsOf(runId)) {
      await moveAction({
        db: db(),
        actionId: action.id,
        from: "awaiting_approval",
        to: "superseded",
        actor: { by: "ingestion" },
        now: at(30),
        changes: { withdrawnBecause: "new_message" },
      });
    }

    expect((await card(runId)).decision).toEqual({ kind: "withdrawn", because: "new_message" });
  });

  it("says an Auto Run needed no decision, and an Escalate Run planned nothing", async () => {
    const autoTicket = await customerWrites("card-auto", at(0));
    const autoRun = await runWith(autoTicket, () => result(), 10);
    const escalateTicket = await customerWrites("card-escalate", at(0));
    const escalateRun = await runWith(escalateTicket, () => result({ route: "escalate", reasonCodes: ["legal_threat"] }), 10);

    expect((await card(autoRun)).decision).toEqual({ kind: "auto" });
    const escalated = await card(escalateRun);
    expect(escalated.decision).toEqual({ kind: "none" });
    expect(escalated.planSteps).toEqual([]);
    expect(escalated.reply).toBeNull();
  });

  it("shows an Auto Run held for approval as pending, with the earlier Action nobody has settled", async () => {
    const ticketId = await customerWrites("card-held", at(0));
    const firstRun = await runWith(ticketId, () => result(), 1);
    const [earlierReply] = await actionsOf(firstRun);
    await moveAction({ db: db(), actionId: earlierReply!.id, from: "approved", to: "executing", actor: EXECUTOR, now: at(5) });
    await moveAction({
      db: db(),
      actionId: earlierReply!.id,
      from: "executing",
      to: "failed",
      actor: EXECUTOR,
      now: at(6),
      changes: { failureText: "Recipient address rejected" },
    });
    await customerWrites("card-held", at(20));
    const heldRun = await runWith(ticketId, () => result(), 21);

    const found = await card(heldRun);

    expect(found.run.route).toBe("auto");
    expect(found.decision).toEqual({ kind: "pending", since: at(22) });
    expect(found.unsettled).toEqual([
      { id: earlierReply!.id, kind: "send_reply", state: "failed", stateChangedAt: at(6), failureText: "Recipient address rejected" },
    ]);
  });
});

describe("the Awaiting approval queue", () => {
  it("lists Tickets whose latest Run waits for a decision, longest waiting first", async () => {
    const later = await customerWrites("queue-later", at(100));
    await runWith(later, refundRun, 110);
    const earlier = await customerWrites("queue-earlier", at(50));
    await runWith(earlier, () => result({ route: "approval", reasonCodes: ["low_confidence"] }), 120);
    const autoAnswered = await customerWrites("queue-auto", at(10));
    await runWith(autoAnswered, () => result(), 130);

    const listed = await listTickets({ db: db(), queue: "awaiting_approval" });

    const ours = listed.map((row) => row.id).filter((id) => [later, earlier, autoAnswered].includes(id));
    expect(ours).toEqual([earlier, later]);
  });
});
