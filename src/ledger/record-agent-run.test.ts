import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { runAgent } from "../agent/run-agent";
import { parsePriceTable } from "../config/prices";
import { tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { EmailedOrder } from "../evals/orders";
import { createFakeStore } from "../store/fake";
import { parsePolicy } from "../store/policy/loader";
import { getRun, recordRun } from "./runs";

const db = useTestDb();

const NOW = new Date("2026-12-14T15:00:00Z");
const ZONE = "America/New_York";
const SENDER = "dana@demo-store.test";
const TICKET = "01900000-0000-7000-8000-0000000000a1";
const RUN = "01900000-0000-7000-8000-000000000001";

const prices = parsePriceTable({
  version: "test-1",
  checkedOn: "2026-12-19",
  models: { "test-model": { inputUsdPer1M: 2, cachedInputUsdPer1M: 0.5, outputUsdPer1M: 10 } },
});

// 80 uncached at $2/M = 160µ, 20 cached at $0.5/M = 10µ, 20 out at $10/M = 200µ: 370µ a call.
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
const text = (body: unknown) => step([{ type: "text", text: JSON.stringify(body) }], "stop");
const toolCall = (toolName: string, input: unknown) =>
  step([{ type: "tool-call", toolCallId: "call-1", toolName, input: JSON.stringify(input) }], "tool-calls");

const order: EmailedOrder = {
  id: "gid://shopify/Order/9001",
  name: "#9001",
  email: SENDER,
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

describe("recording a runAgent result", () => {
  it("reads back what the agent decided, read and cost", async () => {
    await db()
      .insert(tickets)
      .values({
        id: TICKET,
        gmailThreadId: "thread-1",
        subject: "Where is my order?",
        customerEmail: SENDER,
        createdAt: NOW,
        status: "processing",
        statusChangedAt: NOW,
        statusChangedBy: "ingestion",
        lastMessageAt: NOW,
      });
    const model = new MockLanguageModelV4({
      modelId: "test-model",
      doGenerate: [
        text({ intents: ["order_status"], confidence: 0.95, extracted: { orderNumbers: ["#9001"], lineItems: [], newAddress: null }, flags: [] }),
        toolCall("getTrackingHistory", {}),
        text({ reply: "Hi Dana, your order is on its way.", citedSectionIds: [], rationale: "Tracking shows it moving." }),
      ] as never,
    });
    let clock = 0;
    const result = await runAgent(
      { ticketId: TICKET, senderEmail: SENDER, messages: [{ direction: "inbound", newContent: "Where is my order #9001?", hasAttachment: false, bodyTruncated: false }], otherOpenTickets: [] },
      {
        store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order] }),
        model,
        now: NOW,
        timeZone: ZONE,
        monotonicMs: () => (clock += 250),
        newActionId: () => "action-1",
        policy: parsePolicy(["# Policy", "", "## Shipping {#shipping}", "Ships in 2 days."].join("\n")),
      },
    );

    await recordRun({ db: db(), runId: RUN, ticketId: TICKET, result, startedAt: NOW, finishedAt: NOW, attempt: 1, trace: null, prices });
    const run = await getRun({ db: db(), runId: RUN });

    expect(run).toMatchObject({
      outcome: "completed",
      route: "auto",
      reasonCodes: [],
      intents: ["order_status"],
      reply: "Hi Dana, your order is on its way.",
      costMicros: 1110,
      trace: null,
    });
    expect(run?.snapshot).toEqual(result.snapshot);
    expect(run?.snapshot?.name).toBe("#9001");
    expect(run?.toolCalls).toEqual([{ toolName: "getTrackingHistory", input: {}, output: expect.anything() }]);
    expect(run?.toolCalls[0]?.output).toEqual(JSON.parse(JSON.stringify(result.toolResults[0]?.output)));
    expect(run?.modelCalls.map((c) => [c.role, c.attempt, c.step, c.costMicros, c.latencyMs])).toEqual([
      ["classify", 1, null, 370, 250],
      ["draft_step", 1, 1, 370, 250],
      ["draft_step", 1, 2, 370, 250],
    ]);
  });
});
