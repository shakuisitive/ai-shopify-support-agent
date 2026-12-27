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
import { syncInbox } from "../inbox/sync";
import { getRun } from "../ledger/runs";
import { untraced } from "../ledger/tracing";
import { createFakeStore } from "../store/fake";
import { processTicket } from "./process-ticket";
import { sweep } from "./sweep";
import { recordingJobs } from "./testing/recording-jobs";
import { ticketAgent } from "./ticket-agent";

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
    await syncInbox({ db: db(), adapter, now: NOW, bodyMaxChars: 8000, log: () => undefined });

    // The sweep finds the new Message's Ticket, as the worker's first pass would.
    const swept = recordingJobs();
    await sweep({ db: db(), jobs: swept.jobs, log: () => undefined });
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
