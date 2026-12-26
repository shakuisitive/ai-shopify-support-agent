import { describe, expect, it } from "vitest";
import type { AgentResult, ModelCallRecord } from "../agent/result";
import { parsePriceTable } from "../config/prices";
import { tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { Snapshot } from "../store/snapshot";
import { getRun, latestRunForTicket, recordRun, wasHistoryTruncated } from "./runs";

const db = useTestDb();

const prices = parsePriceTable({
  version: "test-1",
  checkedOn: "2026-12-19",
  models: { "model-a": { inputUsdPer1M: 2, cachedInputUsdPer1M: 0.5, outputUsdPer1M: 10 } },
});

const TICKET = "01900000-0000-7000-8000-0000000000a1";
const RUN_1 = "01900000-0000-7000-8000-000000000001";
const STARTED = new Date("2026-12-26T09:00:00.000Z");
const FINISHED = new Date("2026-12-26T09:00:04.250Z");

async function addTicket(id = TICKET) {
  await db()
    .insert(tickets)
    .values({
      id,
      gmailThreadId: `thread-${id}`,
      subject: "Where is my order?",
      customerEmail: "dana@demo-store.test",
      createdAt: STARTED,
      status: "processing",
      statusChangedAt: STARTED,
      statusChangedBy: "ingestion",
      lastMessageAt: STARTED,
    });
}

const snapshot: Snapshot = {
  schemaVersion: 1,
  orderId: "gid://shopify/Order/9001",
  name: "#9001",
  email: "dana@demo-store.test",
  customerFirstName: "Dana",
  processedAt: "2026-12-20T10:00:00Z",
  currency: "USD",
  fulfillmentStatus: "FULFILLED",
  financialStatus: "PAID",
  returnStatus: "NO_RETURN",
  cancelledAt: null,
  cancelReason: null,
  lineItems: [
    { id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 0 },
  ],
  totals: { orderTotal: { amount: "24.0", currencyCode: "USD" }, totalRefunded: { amount: "0.0", currencyCode: "USD" } },
  refunds: [],
  shippingAddress: null,
  fulfillments: [],
};

/** A per-call usage report in the shape `runAgent` records. */
const usage = (input: number, cacheRead: number, output: number) => ({
  inputTokens: input,
  inputTokenDetails: { noCacheTokens: input - cacheRead, cacheReadTokens: cacheRead, cacheWriteTokens: undefined },
  outputTokens: output,
  outputTokenDetails: { textTokens: output, reasoningTokens: 0 },
  totalTokens: input + output,
});

const call = (over: Partial<ModelCallRecord> = {}): ModelCallRecord => ({
  role: "classify",
  modelId: "model-a",
  attempt: 1,
  step: null,
  usage: usage(1000, 0, 100),
  elapsedMs: 800,
  ...over,
});

const result = (over: Partial<AgentResult> = {}): AgentResult => ({
  intents: ["order_status", "policy_question"],
  confidence: 0.62,
  extracted: { orderNumbers: ["#9001"], lineItems: [{ title: "Canvas Tote", quantity: 1 }], newAddress: null },
  flags: ["upset"],
  route: "approval",
  reasonCodes: ["upset_customer", "low_confidence", "history_truncated"],
  snapshot,
  draft: { reply: "Hi Dana, your tote is on its way.", citedSectionIds: ["shipping", "returns"], rationale: "Tracking shows it moving." },
  toolCalls: [
    { toolName: "getTrackingHistory", input: {} },
    { toolName: "getPolicySection", input: { id: "warranty" } },
  ],
  toolResults: [
    { toolName: "getTrackingHistory", input: {}, output: { events: [{ status: "IN_TRANSIT" }] } },
    { toolName: "getPolicySection", input: { id: "warranty" }, output: { error: "unknown_section" } },
  ],
  actions: [],
  modelCalls: [
    // 1000 uncached in at $2/M = 2000µ, 100 out at $10/M = 1000µ: 3000µ.
    call(),
    // 600 uncached at $2/M = 1200µ, 400 cached at $0.5/M = 200µ, 50 out at $10/M = 500µ: 1900µ.
    call({ role: "draft", step: 1, usage: usage(1000, 400, 50), elapsedMs: 1200 }),
  ],
  thresholdSides: null,
  retryable: false,
  outcome: "completed",
  ...over,
});

const record = (over: Partial<Parameters<typeof recordRun>[0]> = {}) =>
  recordRun({
    db: db(),
    runId: RUN_1,
    ticketId: TICKET,
    result: result(),
    startedAt: STARTED,
    finishedAt: FINISHED,
    attempt: 1,
    trace: { traceId: "trace-1", traceUrl: "https://laminar.test/trace/trace-1" },
    prices,
    ...over,
  });

describe("recordRun and getRun", () => {
  it("reads a recorded Run back with every field, and its cost is the sum of its calls", async () => {
    await addTicket();
    expect(await record()).toEqual({ runId: RUN_1, costMicros: 4900 });

    const run = await getRun({ db: db(), runId: RUN_1 });
    expect(run).toEqual({
      id: RUN_1,
      ticketId: TICKET,
      attempt: 1,
      rerunOfRunId: null,
      startedAt: STARTED,
      finishedAt: FINISHED,
      outcome: "completed",
      retryable: false,
      intents: ["order_status", "policy_question"],
      confidence: 0.62,
      extracted: { orderNumbers: ["#9001"], lineItems: [{ title: "Canvas Tote", quantity: 1 }], newAddress: null },
      flags: ["upset"],
      route: "approval",
      reasonCodes: ["upset_customer", "low_confidence", "history_truncated"],
      snapshot,
      reply: "Hi Dana, your tote is on its way.",
      citedSectionIds: ["shipping", "returns"],
      rationale: "Tracking shows it moving.",
      toolCalls: [
        { toolName: "getTrackingHistory", input: {}, output: { events: [{ status: "IN_TRANSIT" }] } },
        { toolName: "getPolicySection", input: { id: "warranty" }, output: { error: "unknown_section" } },
      ],
      costMicros: 4900,
      trace: { traceId: "trace-1", traceUrl: "https://laminar.test/trace/trace-1" },
      modelCalls: [
        {
          seq: 1,
          role: "classify",
          attempt: 1,
          step: null,
          modelId: "model-a",
          inputUncached: 1000,
          inputCacheRead: 0,
          inputCacheWrite: 0,
          outputText: 100,
          outputReasoning: 0,
          usageMissing: false,
          rawUsage: usage(1000, 0, 100),
          latencyMs: 800,
          costMicros: 3000,
          priceTableVersion: "test-1",
          at: STARTED,
        },
        {
          seq: 2,
          role: "draft_step",
          attempt: 1,
          step: 1,
          modelId: "model-a",
          inputUncached: 600,
          inputCacheRead: 400,
          inputCacheWrite: 0,
          outputText: 50,
          outputReasoning: 0,
          usageMissing: false,
          rawUsage: usage(1000, 400, 50),
          latencyMs: 1200,
          costMicros: 1900,
          priceTableVersion: "test-1",
          at: STARTED,
        },
      ],
    });
  });
});

describe("recordRun model calls", () => {
  it("names a Classify retry and each Draft step, and keeps a call that reported no usage at zero cost", async () => {
    await addTicket();
    await record({
      result: result({
        modelCalls: [
          call({ usage: undefined, elapsedMs: null }),
          call({ attempt: 2 }),
          call({ role: "draft", step: 1 }),
          call({ role: "draft", step: 2 }),
          call({ role: "draft", attempt: 2, step: 1, usage: {} }),
        ],
      }),
    });

    const run = await getRun({ db: db(), runId: RUN_1 });
    expect(run?.modelCalls.map((c) => [c.seq, c.role, c.attempt, c.step, c.usageMissing, c.costMicros])).toEqual([
      [1, "classify", 1, null, true, 0],
      [2, "classify_retry", 2, null, false, 3000],
      [3, "draft_step", 1, 1, false, 3000],
      [4, "draft_step", 1, 2, false, 3000],
      [5, "draft_step", 2, 1, true, 0],
    ]);
    expect(run?.modelCalls[0]).toMatchObject({ inputUncached: 0, outputText: 0, rawUsage: null, latencyMs: null });
    expect(run?.costMicros).toBe(9000);
  });

  it("refuses a call whose model has no price and writes nothing", async () => {
    await addTicket();
    await expect(
      record({ result: result({ modelCalls: [call(), call({ role: "draft", step: 1, modelId: "model-unpriced" })] }) }),
    ).rejects.toThrow("model-unpriced");
    expect(await getRun({ db: db(), runId: RUN_1 })).toBeNull();
  });
});

describe("recordRun Snapshot", () => {
  it.each(["store_unavailable", "budget_exhausted", "classify_failed"] as const)(
    "keeps no Snapshot for a %s Run, but counts its model calls",
    async (outcome) => {
      await addTicket();
      await record({
        result: result({ outcome, retryable: outcome === "store_unavailable", route: "escalate", snapshot, draft: null, toolResults: [] }),
      });
      const run = await getRun({ db: db(), runId: RUN_1 });
      expect(run).toMatchObject({ outcome, snapshot: null, costMicros: 4900 });
      expect(run?.modelCalls).toHaveLength(2);
    },
  );

  it("refuses a Snapshot that does not match the Snapshot schema", async () => {
    await addTicket();
    const broken = { ...snapshot, schemaVersion: 2 } as unknown as Snapshot;
    await expect(record({ result: result({ snapshot: broken }) })).rejects.toThrow();
    expect(await getRun({ db: db(), runId: RUN_1 })).toBeNull();
  });
});

describe("recordRun error Run", () => {
  it.each([true, false])("stores a Run whose agent call threw, with no model calls and retryable %s", async (retryable) => {
    await addTicket();
    expect(await record({ result: { outcome: "error", retryable }, trace: null })).toEqual({ runId: RUN_1, costMicros: 0 });
    expect(await getRun({ db: db(), runId: RUN_1 })).toMatchObject({
      outcome: "error",
      retryable,
      route: null,
      reasonCodes: [],
      snapshot: null,
      reply: null,
      toolCalls: [],
      costMicros: 0,
      trace: null,
      modelCalls: [],
    });
  });
});

describe("recordRun in a transaction", () => {
  it("leaves nothing when the transaction rolls back", async () => {
    await addTicket();
    await expect(
      db().transaction(async (tx) => {
        await record({ db: tx });
        throw new Error("a later write in the same transaction failed");
      }),
    ).rejects.toThrow("a later write");
    expect(await getRun({ db: db(), runId: RUN_1 })).toBeNull();
  });
});

describe("recordRun re-run link", () => {
  it("keeps the attempt number and the Run it re-ran", async () => {
    await addTicket();
    await record();
    const RUN_2 = "01900000-0000-7000-8000-000000000002";
    await record({ runId: RUN_2, attempt: 2, rerunOfRunId: RUN_1, startedAt: FINISHED, finishedAt: FINISHED });
    expect(await getRun({ db: db(), runId: RUN_2 })).toMatchObject({ attempt: 2, rerunOfRunId: RUN_1 });
  });
});

describe("getRun", () => {
  it("is null for an unknown or malformed id", async () => {
    expect(await getRun({ db: db(), runId: RUN_1 })).toBeNull();
    expect(await getRun({ db: db(), runId: "not-a-run" })).toBeNull();
  });
});

describe("latestRunForTicket", () => {
  it("returns the Ticket's newest Run, or none", async () => {
    const OTHER = "01900000-0000-7000-8000-0000000000b2";
    await addTicket();
    await addTicket(OTHER);
    expect(await latestRunForTicket({ db: db(), ticketId: TICKET })).toBeNull();

    const later = (minutes: number) => new Date(STARTED.getTime() + minutes * 60_000);
    await record({ runId: "01900000-0000-7000-8000-000000000003", startedAt: later(10), finishedAt: later(11) });
    await record({ runId: "01900000-0000-7000-8000-000000000002", startedAt: later(20), finishedAt: later(21) });
    await record({ runId: "01900000-0000-7000-8000-000000000001", startedAt: later(0), finishedAt: later(1) });
    await record({ runId: "01900000-0000-7000-8000-000000000009", ticketId: OTHER, startedAt: later(30), finishedAt: later(31) });

    expect((await latestRunForTicket({ db: db(), ticketId: TICKET }))?.id).toBe("01900000-0000-7000-8000-000000000002");
  });
});

describe("wasHistoryTruncated", () => {
  it("says whether the Run's thread was over the history cap", async () => {
    await addTicket();
    await record();
    await record({ runId: "01900000-0000-7000-8000-000000000002", result: result({ reasonCodes: ["low_confidence"] }) });
    expect(wasHistoryTruncated((await getRun({ db: db(), runId: RUN_1 }))!)).toBe(true);
    expect(wasHistoryTruncated((await getRun({ db: db(), runId: "01900000-0000-7000-8000-000000000002" }))!)).toBe(false);
  });
});
