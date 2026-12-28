import { randomUUIDv7 } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import type { AgentResult } from "../../agent/result";
import { priceTable } from "../../config/prices";
import type { Db } from "../../db/db";
import { actions, operators } from "../../db/schema";
import { ingestMessage } from "../../inbox/ingest";
import { parsedMessage } from "../../inbox/testing/parsed-message";
import { untraced } from "../../ledger/tracing";
import { buildRefundOrder, buildSendReply } from "../../store/actions";
import { processTicket, type ProcessTicketDeps } from "../process-ticket";
import { supersedeWaitingActions } from "../supersede";
import { recordingJobs } from "./recording-jobs";
import { snapshotOf } from "./snapshot";

const ORDER = "gid://shopify/Order/5002";

/** A model call's usage as the AI SDK reports it, so the Run costs more than nothing. */
const USAGE = {
  inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
  raw: { input_tokens: 100, output_tokens: 20, cached_tokens: 20 },
};

export const REFUND_REPLY = "Hi Grace, your refund of $36.00 for the two mugs is on its way.";

/** An Auto order-status Run with a reply and no Actions of its own, changed by `over`. */
export function cannedResult(over: Partial<AgentResult> = {}): AgentResult {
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
export function refundResult(ticketId: string): AgentResult {
  return cannedResult({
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

/** Grace writes on `thread` at `when`, opening a Ticket or adding to it; returns the Ticket id. */
export async function customerWrites(db: Db, thread: string, when: Date): Promise<string> {
  messageCount += 1;
  const ingested = await ingestMessage({
    db,
    inbox: { address: "support@demo-store.test" },
    bodyMaxChars: 8000,
    onActivity: supersedeWaitingActions,
    now: when,
    message: parsedMessage({
      gmailMessageId: `canned-msg-${messageCount}`,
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

/** Runs processTicket on the Ticket with a canned result, its clock ticking once a second from `start`; returns the Run id. */
export async function runWith(db: Db, ticketId: string, build: (ticketId: string) => AgentResult, start: Date): Promise<string> {
  let tick = 0;
  const deps: ProcessTicketDeps = {
    db,
    agent: async (ticket) => build(ticket.ticketId),
    now: () => new Date(start.getTime() + 1000 * tick++),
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

/** A Run's Actions in `seq` order. */
export async function actionsOf(db: Db, runId: string) {
  return db.select().from(actions).where(eq(actions.runId, runId)).orderBy(asc(actions.seq));
}

/** Stores an Operator and returns them as an Action or status actor. */
export async function anOperator(db: Db, name = "Olive Operator") {
  const [row] = await db
    .insert(operators)
    .values({ email: `olive-${randomUUIDv7()}@demo-store.test`, name, passwordHash: "x" })
    .returning({ id: operators.id });
  return { by: "operator", operatorId: row!.id } as const;
}
