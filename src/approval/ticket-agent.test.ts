import { randomUUIDv7 } from "node:crypto";
import { MockLanguageModelV4 } from "ai/test";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL_ID } from "../config/env";
import { priceTable } from "../config/prices";
import { actions, messages, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { connectLocalInbox, localInboxAdapter, queueLocalInboundEmail } from "../inbox/local-adapter";
import { reasonText } from "../inbox/reason-text";
import { syncInbox } from "../inbox/sync";
import { getRun } from "../ledger/runs";
import { untraced } from "../ledger/tracing";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import { executeRun } from "./execute-run";
import { processTicket } from "./process-ticket";
import { sweep } from "./sweep";
import { recordingJobs } from "./testing/recording-jobs";
import { sweepDepsFor } from "./testing/sweep-deps";
import { ticketAgent } from "./ticket-agent";
import { supersedeWaitingActions } from "./supersede";

const db = useTestDb();
const ZONE = "America/New_York";
const NOW = new Date("2026-12-14T15:00:00Z");
const INBOX = "support@demo-store.test";
const CUSTOMER = "dana@demo-store.test";

const USAGE = {
  inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
  raw: { input_tokens: 100, output_tokens: 20, cached_tokens: 20 },
};

const step = (content: unknown[], finish: "stop" | "tool-calls") => ({
  content,
  finishReason: { unified: finish, raw: undefined },
  usage: USAGE,
  warnings: [],
});
const textStep = (body: unknown) => step([{ type: "text", text: JSON.stringify(body) }], "stop");
const toolStep = (toolName: string, input: unknown) =>
  step([{ type: "tool-call", toolCallId: "call-1", toolName, input: JSON.stringify(input) }], "tool-calls");

const REPLY = "Hi Dana, your order #9001 is on its way.";

/** Classify reads an order-status question about #9001; Draft reads the tracking and answers. */
const model = () =>
  new MockLanguageModelV4({
    modelId: DEFAULT_MODEL_ID,
    doGenerate: [
      textStep({ intents: ["order_status"], confidence: 0.95, extracted: { orderNumbers: ["#9001"], lineItems: [], newAddress: null }, flags: [] }),
      toolStep("getTrackingHistory", {}),
      textStep({ reply: REPLY, citedSectionIds: [], rationale: "Tracking shows it moving." }),
    ] as never,
  });

const inTransit: EmailedOrder = {
  id: "gid://shopify/Order/9001",
  name: "#9001",
  email: CUSTOMER,
  customerFirstName: "Dana",
  processedDaysAgo: 5,
  currency: "USD",
  lineItems: [{ id: "gid://shopify/LineItem/9001", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1 }],
  total: "24.0",
  totalRefunded: "0.0",
  fulfillmentStatus: "FULFILLED",
  fulfillments: [
    {
      id: "gid://shopify/Fulfillment/9001",
      status: "SUCCESS",
      displayStatus: "IN_TRANSIT",
      carrier: "Parcelway",
      trackingNumber: "PW1",
      trackingUrl: null,
      estimatedDeliveryAt: null,
      created: { daysAgo: 3 },
      delivered: null,
      events: [{ status: "IN_TRANSIT", at: { daysAgo: 1 }, message: "Departed hub" }],
    },
  ],
};

describe("a customer email through the worker's Run", () => {
  it("goes from the local Inbox to a recorded Auto Run with its reply Action, a new Ticket status and executeRun sent", async () => {
    const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => NOW });
    await connectLocalInbox({ db: db(), adapter, now: NOW });
    await queueLocalInboundEmail({
      db: db(),
      inboxAddress: INBOX,
      now: NOW,
      email: { fromAddress: CUSTOMER, fromName: "Dana Reyes", subject: "Where is my order?", body: "Where is my order #9001?", thread: null },
    });
    await syncInbox({ db: db(), adapter, now: NOW, bodyMaxChars: 8000, onActivity: supersedeWaitingActions, log: () => undefined });

    // The sweep finds the new Message's Ticket, as the worker's first pass would.
    const swept = recordingJobs();
    await sweep(sweepDepsFor({ db: db(), jobs: swept.jobs, now: NOW }));
    const [found] = swept.sent;
    if (found?.name !== "processTicket") throw new Error("expected the sweep to send processTicket");
    const { ticketId } = found;

    const { jobs, sent } = recordingJobs();
    const outcome = await processTicket({
      ticketId,
      deps: {
        db: db(),
        agent: ticketAgent({
          store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [inTransit] }),
          model: model(),
          timeZone: ZONE,
          now: () => NOW,
        }),
        now: () => NOW,
        newId: () => randomUUIDv7(),
        prices: priceTable,
        jobs,
        tracing: untraced,
        spendCapMicros: null,
        retryDelaysSeconds: [60, 300],
        log: () => undefined,
      },
    });

    if (outcome.kind !== "ran") throw new Error(`expected a Run, got ${outcome.kind}`);
    const run = await getRun({ db: db(), runId: outcome.runId });
    expect(run).toMatchObject({ ticketId, route: "auto", reply: REPLY, trace: null });
    expect(run?.modelCalls.length).toBeGreaterThan(0);

    const planned = await db().select().from(actions).where(eq(actions.runId, outcome.runId)).orderBy(asc(actions.seq));
    expect(planned.map((a) => [a.kind, a.state])).toEqual([["send_reply", "approved"]]);
    const [ticket] = await db().select({ status: tickets.status }).from(tickets).where(eq(tickets.id, ticketId));
    expect(ticket?.status).toBe("executing");
    const stored = await db().select({ processedAt: messages.processedAt }).from(messages).where(eq(messages.ticketId, ticketId));
    expect(stored.every((m) => m.processedAt !== null)).toBe(true);
    expect(sent).toEqual([{ name: "executeRun", runId: outcome.runId }]);
  });
});

describe("a customer email answered end to end", () => {
  it("goes from an ingested Message through an Auto Run to a reply sent through the local Inbox, and the Ticket is answered", async () => {
    const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => NOW });
    await connectLocalInbox({ db: db(), adapter, now: NOW });
    await queueLocalInboundEmail({
      db: db(),
      inboxAddress: INBOX,
      now: NOW,
      email: { fromAddress: CUSTOMER, fromName: "Dana Reyes", subject: "Where is my parcel?", body: "Where is my order #9001?", thread: null },
    });
    await syncInbox({ db: db(), adapter, now: NOW, bodyMaxChars: 8000, onActivity: supersedeWaitingActions, log: () => undefined });
    const [ticket] = await db().select({ id: tickets.id }).from(tickets).where(eq(tickets.subject, "Where is my parcel?"));
    const store = createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [inTransit] });

    const { jobs, sent } = recordingJobs();
    await processTicket({
      ticketId: ticket!.id,
      deps: {
        db: db(),
        agent: ticketAgent({ store, model: model(), timeZone: ZONE, now: () => NOW }),
        now: () => NOW,
        newId: () => randomUUIDv7(),
        prices: priceTable,
        jobs,
        tracing: untraced,
        spendCapMicros: null,
        retryDelaysSeconds: [60, 300],
        log: () => undefined,
      },
    });
    const [job] = sent;
    if (job?.name !== "executeRun") throw new Error("expected executeRun to be sent");

    await executeRun({
      runId: job.runId,
      deps: {
        db: db(),
        store,
        inbox: adapter,
        jobs: recordingJobs().jobs,
        now: () => NOW,
        timeZone: "America/New_York",
        policyConfig,
        tracing: untraced,
        bodyMaxChars: 8000,
        replyDeferralHours: 24,
        log: () => undefined,
      },
    });

    const thread = await db()
      .select({ direction: messages.direction, text: messages.newContent })
      .from(messages)
      .where(eq(messages.ticketId, ticket!.id))
      .orderBy(asc(messages.internalDate), asc(messages.direction));
    expect(thread).toEqual([
      { direction: "inbound", text: "Where is my order #9001?" },
      { direction: "outbound", text: REPLY },
    ]);
    const [answered] = await db().select({ status: tickets.status }).from(tickets).where(eq(tickets.id, ticket!.id));
    expect(answered?.status).toBe("answered");
  });
});

describe("the spend cap on the worker's Run", () => {
  /** A customer email from the local Inbox to its new Ticket's id. */
  async function customerEmails(adapter: ReturnType<typeof localInboxAdapter>, subject: string): Promise<string> {
    await queueLocalInboundEmail({
      db: db(),
      inboxAddress: INBOX,
      now: NOW,
      email: { fromAddress: CUSTOMER, fromName: "Dana Reyes", subject, body: "Where is my order #9001?", thread: null },
    });
    await syncInbox({ db: db(), adapter, now: NOW, bodyMaxChars: 8000, onActivity: supersedeWaitingActions, log: () => undefined });
    const [ticket] = await db().select({ id: tickets.id }).from(tickets).where(eq(tickets.subject, subject));
    if (!ticket) throw new Error(`no Ticket for ${subject}`);
    return ticket.id;
  }

  const runOn = (ticketId: string, languageModel: MockLanguageModelV4, spendCapMicros: number | null) =>
    processTicket({
      ticketId,
      deps: {
        db: db(),
        agent: ticketAgent({
          store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [inTransit] }),
          model: languageModel,
          timeZone: ZONE,
          now: () => NOW,
        }),
        now: () => NOW,
        newId: () => randomUUIDv7(),
        prices: priceTable,
        jobs: recordingJobs().jobs,
        tracing: untraced,
        spendCapMicros,
        retryDelaysSeconds: [60, 300],
        log: () => undefined,
      },
    });

  it("makes no model call once spend is past the cap: the Run is budget_exhausted and the Operator sees the spending limit", async () => {
    const adapter = localInboxAdapter({ db: db(), address: INBOX, now: () => NOW });
    await connectLocalInbox({ db: db(), adapter, now: NOW });
    await runOn(await customerEmails(adapter, "First question"), model(), null);
    const ticketId = await customerEmails(adapter, "Second question");
    const capped = model();

    const outcome = await runOn(ticketId, capped, 0);

    if (outcome.kind !== "ran") throw new Error(`expected a Run, got ${outcome.kind}`);
    expect(capped.doGenerateCalls).toHaveLength(0);
    const run = await getRun({ db: db(), runId: outcome.runId });
    expect(run).toMatchObject({ outcome: "budget_exhausted", route: "escalate", reasonCodes: ["budget_exhausted"], costMicros: 0 });
    const [ticket] = await db().select().from(tickets).where(eq(tickets.id, ticketId));
    expect(ticket).toMatchObject({ status: "needs_operator", statusReasonCode: "budget_exhausted" });
    expect(reasonText(ticket?.statusReasonCode ?? null)).toBe("Agent's spending limit reached");
    expect(await db().select().from(actions).where(eq(actions.runId, outcome.runId))).toEqual([]);
  });
});
