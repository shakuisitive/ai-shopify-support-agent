import { describe, expect, it } from "vitest";
import type { AgentResult, ModelCallRecord } from "../agent/result";
import { parsePriceTable } from "../config/prices";
import { tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import type { Snapshot } from "../store/snapshot";
import { costForTickets, costForTicketsCreatedIn, getRun, latestRouteForTickets, latestRunForTicket, recordRun, runsForTicket, wasHistoryTruncated } from "./runs";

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

async function addTicket(id = TICKET, createdAt = STARTED) {
  await db()
    .insert(tickets)
    .values({
      id,
      gmailThreadId: `thread-${id}`,
      subject: "Where is my order?",
      customerEmail: "dana@demo-store.test",
      createdAt,
      status: "processing",
      statusChangedAt: createdAt,
      statusChangedBy: "ingestion",
      lastMessageAt: createdAt,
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

describe("runsForTicket", () => {
  const OTHER = "01900000-0000-7000-8000-0000000000b2";
  const RUN_OLDEST = "01900000-0000-7000-8000-000000000010";
  const RUN_MIDDLE = "01900000-0000-7000-8000-000000000011";
  const RUN_NEWEST = "01900000-0000-7000-8000-000000000012";
  const hours = (h: number) => new Date(STARTED.getTime() + h * 3_600_000);
  // The middle Run is 7 days and an hour old, past the 7-day retention; the newest is 5 days old.
  const NOW = hours(7 * 24 + 1);

  async function recordThreeRuns() {
    await addTicket();
    await addTicket(OTHER);
    await record({
      runId: RUN_NEWEST,
      startedAt: hours(50),
      finishedAt: hours(50),
      trace: { traceId: "trace-newest", traceUrl: "https://laminar.test/trace/trace-newest" },
      result: result({
        route: "auto",
        reasonCodes: [],
        modelCalls: [call(), call({ role: "draft", step: 1, usage: undefined, elapsedMs: null })],
      }),
    });
    await record({
      runId: RUN_MIDDLE,
      startedAt: STARTED,
      finishedAt: FINISHED,
      result: result({
        modelCalls: [
          call(),
          call({ attempt: 2 }),
          call({ role: "draft", step: 1, usage: usage(1000, 400, 50) }),
          // 2000 uncached at $2/M = 4000µ, 200 out at $10/M = 2000µ: 6000µ.
          call({ role: "draft", step: 2, usage: usage(2000, 0, 200) }),
        ],
      }),
    });
    await record({ runId: RUN_OLDEST, startedAt: hours(-1), finishedAt: hours(-1), result: { outcome: "error", retryable: true }, trace: null });
    await record({ runId: "01900000-0000-7000-8000-000000000019", ticketId: OTHER, startedAt: hours(1), finishedAt: hours(1) });
  }

  const tokens = (inputUncached: number, inputCacheRead: number, outputText: number) => ({
    inputUncached,
    inputCacheRead,
    inputCacheWrite: 0,
    outputText,
    outputReasoning: 0,
  });

  it("lists the Ticket's Runs oldest first with their role split, tokens, cost and trace, and the Ticket total", async () => {
    await recordThreeRuns();

    expect(await runsForTicket({ db: db(), ticketId: TICKET, now: NOW, traceRetentionDays: 7 })).toEqual({
      runs: [
        {
          id: RUN_OLDEST,
          attempt: 1,
          rerunOfRunId: null,
          startedAt: hours(-1),
          finishedAt: hours(-1),
          outcome: "error",
          route: null,
          reasonCodes: [],
          roles: [],
          tokens: tokens(0, 0, 0),
          costMicros: 0,
          trace: null,
          traceLikelyExpired: false,
        },
        {
          id: RUN_MIDDLE,
          attempt: 1,
          rerunOfRunId: null,
          startedAt: STARTED,
          finishedAt: FINISHED,
          outcome: "completed",
          route: "approval",
          reasonCodes: ["upset_customer", "low_confidence", "history_truncated"],
          roles: [
            { role: "classify", calls: 1, tokens: tokens(1000, 0, 100), costMicros: 3000 },
            { role: "classify_retry", calls: 1, tokens: tokens(1000, 0, 100), costMicros: 3000 },
            { role: "draft_step", calls: 2, tokens: tokens(2600, 400, 250), costMicros: 7900 },
          ],
          tokens: tokens(4600, 400, 450),
          costMicros: 13900,
          trace: { traceId: "trace-1", traceUrl: "https://laminar.test/trace/trace-1" },
          traceLikelyExpired: true,
        },
        {
          id: RUN_NEWEST,
          attempt: 1,
          rerunOfRunId: null,
          startedAt: hours(50),
          finishedAt: hours(50),
          outcome: "completed",
          route: "auto",
          reasonCodes: [],
          roles: [
            { role: "classify", calls: 1, tokens: tokens(1000, 0, 100), costMicros: 3000 },
            { role: "draft_step", calls: 1, tokens: tokens(0, 0, 0), costMicros: 0 },
          ],
          tokens: tokens(1000, 0, 100),
          costMicros: 3000,
          trace: { traceId: "trace-newest", traceUrl: "https://laminar.test/trace/trace-newest" },
          traceLikelyExpired: false,
        },
      ],
      totalCostMicros: 16900,
    });
  });

  it("marks traces against the retention it is given, 7 days by default", async () => {
    await recordThreeRuns();
    const expiry = async (traceRetentionDays?: number) =>
      (await runsForTicket({ db: db(), ticketId: TICKET, now: NOW, traceRetentionDays })).runs.map((r) => r.traceLikelyExpired);

    expect(await expiry()).toEqual([false, true, false]);
    expect(await expiry(30)).toEqual([false, false, false]);
    expect(await expiry(1)).toEqual([false, true, true]);
  });

  it("never marks a trace with no link as expired", async () => {
    await addTicket();
    await record({ trace: { traceId: "trace-unlinked", traceUrl: null } });
    const [run] = (await runsForTicket({ db: db(), ticketId: TICKET, now: new Date("2027-06-01T00:00:00Z") })).runs;
    expect(run).toMatchObject({ trace: { traceId: "trace-unlinked", traceUrl: null }, traceLikelyExpired: false });
  });

  it("is empty with a zero total for a Ticket with no Runs or a malformed id", async () => {
    await addTicket();
    expect(await runsForTicket({ db: db(), ticketId: TICKET, now: NOW })).toEqual({ runs: [], totalCostMicros: 0 });
    expect(await runsForTicket({ db: db(), ticketId: "not-a-ticket", now: NOW })).toEqual({ runs: [], totalCostMicros: 0 });
  });
});

describe("latestRouteForTickets", () => {
  const SECOND = "01900000-0000-7000-8000-0000000000b2";
  const NO_RUNS = "01900000-0000-7000-8000-0000000000b3";
  const UNLISTED = "01900000-0000-7000-8000-0000000000b4";
  const minutes = (m: number) => new Date(STARTED.getTime() + m * 60_000);

  it("gives each listed Ticket its latest Run's Route and Reason codes, and nothing for a Ticket with no Run", async () => {
    for (const id of [TICKET, SECOND, NO_RUNS, UNLISTED]) await addTicket(id);
    await record({ runId: "01900000-0000-7000-8000-000000000021", startedAt: minutes(30), finishedAt: minutes(31) });
    await record({
      runId: "01900000-0000-7000-8000-000000000022",
      startedAt: minutes(0),
      finishedAt: minutes(1),
      result: result({ route: "auto", reasonCodes: [] }),
    });
    await record({
      runId: "01900000-0000-7000-8000-000000000023",
      ticketId: SECOND,
      startedAt: minutes(5),
      finishedAt: minutes(6),
      result: result({ route: "escalate", reasonCodes: ["legal_threat", "upset_customer"] }),
    });
    await record({
      runId: "01900000-0000-7000-8000-000000000024",
      ticketId: SECOND,
      startedAt: minutes(40),
      finishedAt: minutes(40),
      result: { outcome: "error", retryable: true },
    });
    await record({ runId: "01900000-0000-7000-8000-000000000025", ticketId: UNLISTED, startedAt: minutes(50), finishedAt: minutes(50) });

    const latest = await latestRouteForTickets({ db: db(), ticketIds: [TICKET, SECOND, NO_RUNS, "not-a-ticket"] });
    expect(latest).toEqual(
      new Map([
        [
          TICKET,
          {
            runId: "01900000-0000-7000-8000-000000000021",
            outcome: "completed",
            route: "approval",
            reasonCodes: ["upset_customer", "low_confidence", "history_truncated"],
          },
        ],
        [SECOND, { runId: "01900000-0000-7000-8000-000000000024", outcome: "error", route: null, reasonCodes: [] }],
      ]),
    );
  });

  it("is empty for no Tickets", async () => {
    expect(await latestRouteForTickets({ db: db(), ticketIds: [] })).toEqual(new Map());
  });
});

describe("costForTickets", () => {
  const SECOND = "01900000-0000-7000-8000-0000000000b2";
  const NO_RUNS = "01900000-0000-7000-8000-0000000000b3";
  const UNLISTED = "01900000-0000-7000-8000-0000000000b4";

  it("sums the cost of every Run of the given Tickets and nothing else", async () => {
    for (const id of [TICKET, SECOND, NO_RUNS, UNLISTED]) await addTicket(id);
    // 4900µ and 3000µ on the first Ticket, 1900µ on the second, 4900µ on a Ticket not asked about.
    await record();
    await record({ runId: "01900000-0000-7000-8000-000000000032", result: result({ modelCalls: [call()] }) });
    await record({
      runId: "01900000-0000-7000-8000-000000000033",
      ticketId: SECOND,
      result: result({ modelCalls: [call({ role: "draft", step: 1, usage: usage(1000, 400, 50) })] }),
    });
    await record({ runId: "01900000-0000-7000-8000-000000000034", ticketId: SECOND, result: { outcome: "error", retryable: false } });
    await record({ runId: "01900000-0000-7000-8000-000000000035", ticketId: UNLISTED });

    expect(await costForTickets({ db: db(), ticketIds: [TICKET, SECOND, NO_RUNS] })).toBe(9800);
    expect(await costForTickets({ db: db(), ticketIds: [SECOND, SECOND, "not-a-ticket"] })).toBe(1900);
    expect(await costForTickets({ db: db(), ticketIds: [NO_RUNS] })).toBe(0);
    expect(await costForTickets({ db: db(), ticketIds: [] })).toBe(0);
  });
});

describe("costForTicketsCreatedIn", () => {
  const DAY_1 = new Date("2026-12-26T00:00:00.000Z");
  const DAY_2 = new Date("2026-12-27T00:00:00.000Z");
  const DAY_3 = new Date("2026-12-28T00:00:00.000Z");
  const SECOND = "01900000-0000-7000-8000-0000000000b2";
  const NEXT_DAY = "01900000-0000-7000-8000-0000000000b3";
  const runId = (n: number) => `01900000-0000-7000-8000-0000000000${40 + n}`;

  async function scenario() {
    await addTicket(TICKET, STARTED);
    await addTicket(SECOND, new Date("2026-12-26T23:59:59.999Z"));
    await addTicket(NEXT_DAY, DAY_2);
    // The first Ticket: 4900µ (1600 uncached, 400 cache reads), then 3000µ the next day (1000 uncached).
    await record({ runId: runId(1) });
    await record({ runId: runId(2), startedAt: DAY_2, finishedAt: DAY_2, result: result({ modelCalls: [call()] }) });
    // The second Ticket: an error Run and a budget-exhausted Run, neither of which called the model,
    // and a Run with a cache write: 250 uncached, 500 cache reads, 250 cache writes.
    await record({ runId: runId(3), ticketId: SECOND, result: { outcome: "error", retryable: true } });
    await record({ runId: runId(4), ticketId: SECOND, result: result({ outcome: "budget_exhausted", route: "escalate", reasonCodes: ["budget_exhausted"], draft: null, modelCalls: [] }) });
    await record({
      runId: runId(5),
      ticketId: SECOND,
      result: result({
        modelCalls: [
          call({
            usage: {
              inputTokens: 1000,
              inputTokenDetails: { noCacheTokens: 250, cacheReadTokens: 500, cacheWriteTokens: 250 },
              outputTokens: 10,
              outputTokenDetails: { textTokens: 10, reasoningTokens: 0 },
              totalTokens: 1010,
            },
          }),
        ],
      }),
    });
    // A Ticket of the next day: 4900µ.
    await record({ runId: runId(6), ticketId: NEXT_DAY, startedAt: DAY_2, finishedAt: DAY_2 });
  }

  it("totals the cost, Runs, Runs that called the model and input tokens of the Tickets created in the range, whenever they ran", async () => {
    await scenario();
    const fifth = (await getRun({ db: db(), runId: runId(5) }))!.costMicros;

    expect(await costForTicketsCreatedIn({ db: db(), cohort: { from: DAY_1, to: DAY_2 } })).toEqual({
      costMicros: 4900 + 3000 + fifth,
      runs: 5,
      runsWithModelCalls: 3,
      inputTokens: { cacheRead: 400 + 500, uncached: 1600 + 1000 + 250, cacheWrite: 250 },
    });
    expect(await costForTicketsCreatedIn({ db: db(), cohort: { from: DAY_2, to: DAY_3 } })).toEqual({
      costMicros: 4900,
      runs: 1,
      runsWithModelCalls: 1,
      inputTokens: { cacheRead: 400, uncached: 1600, cacheWrite: 0 },
    });
  });

  it("is all zeros for a range with no Tickets", async () => {
    await scenario();
    expect(await costForTicketsCreatedIn({ db: db(), cohort: { from: DAY_3 } })).toEqual({
      costMicros: 0,
      runs: 0,
      runsWithModelCalls: 0,
      inputTokens: { cacheRead: 0, uncached: 0, cacheWrite: 0 },
    });
  });

  it("gives the same total as costForTickets on the same Tickets", async () => {
    await scenario();
    for (const [cohort, ticketIds] of [
      [{ from: DAY_1, to: DAY_2 }, [TICKET, SECOND]],
      [{ from: DAY_2 }, [NEXT_DAY]],
      [{}, [TICKET, SECOND, NEXT_DAY]],
    ] as const) {
      const { costMicros } = await costForTicketsCreatedIn({ db: db(), cohort });
      expect(costMicros).toBe(await costForTickets({ db: db(), ticketIds }));
    }
  });
});
