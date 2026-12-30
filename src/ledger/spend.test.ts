import { describe, expect, it } from "vitest";
import type { AgentResult, ModelCallRecord } from "../agent/result";
import { parsePriceTable } from "../config/prices";
import { modelCalls, tickets } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { recordRun } from "./runs";
import { createActions, moveAction } from "../approval/actions";
import type { ActionState, SystemActor } from "../db/schema";
import { buildSendReply, serialisePayload } from "../store/actions";
import { appSpendMicros, cachedInputShare, spendCapStatus, withdrawnRunSpendMicros } from "./spend";

const db = useTestDb();

const prices = parsePriceTable({
  version: "test-1",
  checkedOn: "2026-12-19",
  models: {
    "model-a": {
      inputUsdPer1M: 2,
      cachedInputUsdPer1M: 0.5,
      outputUsdPer1M: 10,
    },
  },
});

const TICKET = "01900000-0000-7000-8000-0000000000a1";
const run = (n: number) => `01900000-0000-7000-8000-0000000000${String(n).padStart(2, "0")}`;

const DAY_1 = new Date("2026-12-26T00:00:00.000Z");
const DAY_2 = new Date("2026-12-27T00:00:00.000Z");
const DAY_3 = new Date("2026-12-28T00:00:00.000Z");

async function addTicket(id = TICKET, createdAt = DAY_1) {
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

/** A per-call usage report in the shape `runAgent` records. */
const usage = (input: number, cacheRead: number, output: number) => ({
  inputTokens: input,
  inputTokenDetails: {
    noCacheTokens: input - cacheRead,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: undefined,
  },
  outputTokens: output,
  outputTokenDetails: { textTokens: output, reasoningTokens: 0 },
  totalTokens: input + output,
});

/** 1000 uncached in at $2/M = 2000µ, 100 out at $10/M = 1000µ: 3000µ. */
const classifyCall = (over: Partial<ModelCallRecord> = {}): ModelCallRecord => ({
  role: "classify",
  modelId: "model-a",
  attempt: 1,
  step: null,
  usage: usage(1000, 0, 100),
  elapsedMs: 800,
  ...over,
});

/** 600 uncached at $2/M = 1200µ, 400 cached at $0.5/M = 200µ, 50 out at $10/M = 500µ: 1900µ. */
const draftCall = (): ModelCallRecord => ({
  ...classifyCall(),
  role: "draft",
  step: 1,
  usage: usage(1000, 400, 50),
});

const result = (over: Partial<AgentResult> = {}): AgentResult => ({
  intents: ["order_status"],
  confidence: 0.9,
  extracted: { orderNumbers: ["#9001"], lineItems: [], newAddress: null },
  flags: [],
  route: "approval",
  reasonCodes: [],
  snapshot: null,
  draft: {
    reply: "Hi Dana, your order is on its way.",
    citedSectionIds: ["shipping"],
    rationale: "Tracking shows it moving.",
  },
  toolCalls: [],
  toolResults: [],
  actions: [],
  modelCalls: [classifyCall(), draftCall()],
  thresholdSides: null,
  retryable: false,
  outcome: "completed",
  ...over,
});

/** Records a Run starting at `startedAt` and lasting five seconds. */
const record = (runId: string, startedAt: Date, over: Partial<AgentResult> = {}, ticketId = TICKET) =>
  recordRun({
    db: db(),
    runId,
    ticketId,
    result: result(over),
    startedAt,
    finishedAt: new Date(startedAt.getTime() + 5000),
    attempt: 1,
    trace: null,
    prices,
  });

const at = (day: Date, hh: number, mm: number, ss = 0) => new Date(day.getTime() + ((hh * 60 + mm) * 60 + ss) * 1000);

describe("appSpendMicros", () => {
  it("is zero with no model calls", async () => {
    expect(await appSpendMicros({ db: db() })).toBe(0);
  });

  it("totals every model call with no range, and counts calls by model-call time with one", async () => {
    await addTicket();
    await record(run(1), at(DAY_1, 9, 0)); // 4900µ on day 1
    await record(run(2), at(DAY_1, 23, 59, 58)); // 4900µ, started on day 1, finished on day 2
    await record(run(3), at(DAY_2, 10, 0), { modelCalls: [classifyCall()] }); // 3000µ on day 2

    expect(await appSpendMicros({ db: db() })).toBe(12800);
    expect(await appSpendMicros({ db: db(), from: DAY_1, to: DAY_2 })).toBe(9800);
    expect(await appSpendMicros({ db: db(), from: DAY_2, to: DAY_3 })).toBe(3000);
    expect(await appSpendMicros({ db: db(), from: DAY_2 })).toBe(3000);
    expect(await appSpendMicros({ db: db(), to: DAY_2 })).toBe(9800);
    // The range is half-open: a call exactly at `from` counts, one exactly at `to` does not.
    expect(
      await appSpendMicros({
        db: db(),
        from: at(DAY_1, 9, 0),
        to: at(DAY_1, 23, 59, 58),
      }),
    ).toBe(4900);
  });

  it("counts every paid call whatever became of its Run", async () => {
    await addTicket();
    const failedClassify = [classifyCall(), classifyCall({ attempt: 2 })];
    await record(run(1), at(DAY_1, 9, 0), {
      outcome: "classify_failed",
      route: "escalate",
      draft: null,
      modelCalls: failedClassify,
    }); // 6000µ
    await record(run(2), at(DAY_1, 9, 5), {
      route: "escalate",
      draft: null,
      modelCalls: [classifyCall()],
    }); // 3000µ
    await record(run(3), at(DAY_1, 9, 10), {
      outcome: "store_unavailable",
      retryable: true,
      draft: null,
      modelCalls: [classifyCall()],
    }); // 3000µ
    await recordRun({
      db: db(),
      runId: run(4),
      ticketId: TICKET,
      result: { outcome: "error", retryable: true },
      startedAt: at(DAY_1, 9, 15),
      finishedAt: at(DAY_1, 9, 16),
      attempt: 1,
      trace: null,
      prices,
    });
    // A call stored against the error Run, as a caller that recovered it would: 3000µ.
    await db()
      .insert(modelCalls)
      .values({
        id: "01900000-0000-7000-8000-0000000000c1",
        runId: run(4),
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
        costMicros: 3000,
        priceTableVersion: "test-1",
        rawUsage: null,
        latencyMs: 800,
        at: at(DAY_1, 9, 15),
      });

    expect(await appSpendMicros({ db: db() })).toBe(15000);
  });
});

const action = (n: number) => `01900000-0000-7000-8000-0000000000d${n}`;

/** Creates reply Actions of a Run as the routing rules do: waiting for the Operator, or approved for an Auto Route. */
async function createdActions(
  runId: string,
  ids: readonly string[],
  state: "awaiting_approval" | "approved",
  when: Date,
  ticketId = TICKET,
) {
  await createActions({
    db: db(),
    runId,
    actions: ids.map((id, i) => ({
      id,
      ticketId,
      kind: "send_reply" as const,
      seq: i + 1,
      payload: serialisePayload(buildSendReply({ actionId: id, ticketId, text: "It ships today." })),
    })),
    state,
    actor: { by: "routing_rules" },
    now: when,
  });
}

/** Moves an Action as the system does, failing the test if the move is refused. */
async function moved(actionId: string, from: ActionState, to: ActionState, by: SystemActor, when: Date) {
  expect(await moveAction({ db: db(), actionId, from, to, actor: { by }, now: when })).toEqual({ moved: true });
}

/** An approved Action the executor claims and sends. */
async function sent(actionId: string, when: Date) {
  await moved(actionId, "approved", "executing", "executor", when);
  await moved(actionId, "executing", "succeeded", "executor", new Date(when.getTime() + 1000));
}

describe("withdrawnRunSpendMicros", () => {
  it("counts only Runs whose Actions all ended superseded or stale", async () => {
    await addTicket();
    // Withdrawn: one Action superseded, the other stale. 4900µ.
    await record(run(1), at(DAY_1, 9, 0));
    await createdActions(run(1), [action(1), action(2)], "approved", at(DAY_1, 9, 1));
    await moved(action(1), "approved", "superseded", "executor", at(DAY_1, 10, 0));
    await moved(action(2), "approved", "stale", "executor", at(DAY_1, 11, 0));
    // Not withdrawn: one Action superseded, the other sent. 4900µ.
    await record(run(2), at(DAY_1, 12, 0));
    await createdActions(run(2), [action(3), action(4)], "approved", at(DAY_1, 12, 1));
    await moved(action(3), "approved", "superseded", "sweep", at(DAY_1, 12, 5));
    await sent(action(4), at(DAY_1, 12, 6));
    // Not withdrawn: it made no Actions (an Escalated Run). 3000µ.
    await record(run(3), at(DAY_1, 13, 0), {
      route: "escalate",
      draft: null,
      modelCalls: [classifyCall()],
    });
    // Not withdrawn: its Action is still waiting. 3000µ.
    await record(run(4), at(DAY_1, 14, 0), { modelCalls: [classifyCall()] });
    await createdActions(run(4), [action(5)], "awaiting_approval", at(DAY_1, 14, 1));
    // Withdrawn, on day 2: its only Action went stale. 3000µ.
    await record(run(5), at(DAY_2, 9, 0), { modelCalls: [classifyCall()] });
    await createdActions(run(5), [action(6)], "approved", at(DAY_2, 9, 1));
    await moved(action(6), "approved", "stale", "executor", at(DAY_2, 10, 0));

    expect(await withdrawnRunSpendMicros({ db: db() })).toBe(7900);
    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_1, to: DAY_2 })).toBe(4900);
    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_2 })).toBe(3000);
    expect(await withdrawnRunSpendMicros({ db: db(), to: DAY_2 })).toBe(4900);
    // Withdrawn Runs still count in the app's spend.
    expect(await appSpendMicros({ db: db() })).toBe(18800);
  });

  it("counts a withdrawn Run's calls by model-call time, from inclusive and to exclusive", async () => {
    await addTicket();
    // Withdrawn, its calls a second before midnight: 4900µ on day 1, though its Action was withdrawn on day 2.
    await record(run(1), at(DAY_1, 23, 59, 59));
    await createdActions(run(1), [action(1)], "awaiting_approval", at(DAY_2, 0, 0, 4));
    await moved(action(1), "awaiting_approval", "superseded", "ingestion", at(DAY_2, 9, 0));
    // Withdrawn, its calls exactly at midnight: 3000µ on day 2.
    await record(run(2), DAY_2, { modelCalls: [classifyCall()] });
    await createdActions(run(2), [action(2)], "approved", at(DAY_2, 0, 0, 5));
    await moved(action(2), "approved", "stale", "executor", at(DAY_2, 0, 1));

    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_2 })).toBe(3000);
    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_2, to: DAY_3 })).toBe(3000);
    expect(await withdrawnRunSpendMicros({ db: db(), to: DAY_2 })).toBe(4900);
    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_1, to: DAY_2 })).toBe(4900);
    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_2, to: DAY_2 })).toBe(0);
  });

  it("finds withdrawn Runs on every Ticket", async () => {
    const OTHER = "01900000-0000-7000-8000-0000000000a2";
    await addTicket();
    await addTicket(OTHER);
    // Withdrawn, on the first Ticket: 4900µ.
    await record(run(1), at(DAY_1, 9, 0));
    await createdActions(run(1), [action(1)], "awaiting_approval", at(DAY_1, 9, 1));
    await moved(action(1), "awaiting_approval", "superseded", "ingestion", at(DAY_1, 10, 0));
    // Withdrawn, on the other Ticket: 3000µ.
    await record(run(2), at(DAY_1, 9, 30), { modelCalls: [classifyCall()] }, OTHER);
    await createdActions(run(2), [action(2)], "approved", at(DAY_1, 9, 31), OTHER);
    await moved(action(2), "approved", "stale", "executor", at(DAY_1, 11, 0));
    // Not withdrawn, on the other Ticket: its Action was sent. 3000µ.
    await record(run(3), at(DAY_1, 12, 0), { modelCalls: [classifyCall()] }, OTHER);
    await createdActions(run(3), [action(3)], "approved", at(DAY_1, 12, 1), OTHER);
    await sent(action(3), at(DAY_1, 12, 2));

    expect(await withdrawnRunSpendMicros({ db: db() })).toBe(7900);
  });

  it("is zero when no Run is withdrawn", async () => {
    await addTicket();
    await record(run(1), at(DAY_1, 9, 0));
    expect(await withdrawnRunSpendMicros({ db: db() })).toBe(0);
  });

  it("narrows to the Runs of Tickets created in a cohort, whenever their calls were made", async () => {
    const LATER = "01900000-0000-7000-8000-0000000000a2";
    await addTicket();
    await addTicket(LATER, DAY_2);
    // Withdrawn, on the day-1 Ticket but run on day 2: 4900µ.
    await record(run(1), at(DAY_2, 9, 0));
    await createdActions(run(1), [action(1)], "awaiting_approval", at(DAY_2, 9, 1));
    await moved(action(1), "awaiting_approval", "superseded", "ingestion", at(DAY_2, 10, 0));
    // Withdrawn, on the day-2 Ticket: 3000µ.
    await record(run(2), at(DAY_2, 11, 0), { modelCalls: [classifyCall()] }, LATER);
    await createdActions(run(2), [action(2)], "approved", at(DAY_2, 11, 1), LATER);
    await moved(action(2), "approved", "stale", "executor", at(DAY_2, 12, 0));
    // Not withdrawn, on the day-1 Ticket: its Action was sent. 3000µ.
    await record(run(3), at(DAY_1, 13, 0), { modelCalls: [classifyCall()] });
    await createdActions(run(3), [action(3)], "approved", at(DAY_1, 13, 1));
    await sent(action(3), at(DAY_1, 13, 2));

    expect(await withdrawnRunSpendMicros({ db: db(), cohort: { from: DAY_1, to: DAY_2 } })).toBe(4900);
    expect(await withdrawnRunSpendMicros({ db: db(), cohort: { from: DAY_2, to: DAY_3 } })).toBe(3000);
    expect(await withdrawnRunSpendMicros({ db: db(), cohort: { from: DAY_3 } })).toBe(0);
    expect(await withdrawnRunSpendMicros({ db: db(), cohort: {} })).toBe(7900);
    // Both rules at once: the cohort's withdrawn Runs, by model-call time.
    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_1, to: DAY_2, cohort: { from: DAY_1, to: DAY_2 } })).toBe(0);
    expect(await withdrawnRunSpendMicros({ db: db(), from: DAY_2, to: DAY_3, cohort: { from: DAY_1, to: DAY_2 } })).toBe(4900);
  });
});

describe("cachedInputShare", () => {
  it("is cache-read input over all input in the range", async () => {
    await addTicket();
    // Day 1: 2000 input, 400 of it cache reads. Day 2: 1000 input, none cached.
    await record(run(1), at(DAY_1, 9, 0));
    await record(run(2), at(DAY_2, 9, 0), { modelCalls: [classifyCall()] });

    expect(await cachedInputShare({ db: db(), from: DAY_1, to: DAY_2 })).toBe(0.2);
    expect(await cachedInputShare({ db: db(), from: DAY_2, to: DAY_3 })).toBe(0);
    expect(await cachedInputShare({ db: db(), from: DAY_1, to: DAY_3 })).toBeCloseTo(400 / 3000);
  });

  it("counts cache writes as input that was not read from the cache", async () => {
    await addTicket();
    await record(run(1), at(DAY_1, 9, 0), {
      modelCalls: [
        classifyCall({
          usage: {
            inputTokens: 1000,
            inputTokenDetails: {
              noCacheTokens: 250,
              cacheReadTokens: 500,
              cacheWriteTokens: 250,
            },
            outputTokens: 10,
            outputTokenDetails: { textTokens: 10, reasoningTokens: 0 },
            totalTokens: 1010,
          },
        }),
      ],
    });
    expect(await cachedInputShare({ db: db(), from: DAY_1, to: DAY_2 })).toBe(0.5);
  });

  it("is zero when the range has no input", async () => {
    await addTicket();
    await record(run(1), at(DAY_1, 9, 0));
    expect(await cachedInputShare({ db: db(), from: DAY_2, to: DAY_3 })).toBe(0);
  });

  it("narrows to the Runs of Tickets created in a cohort, whenever their calls were made", async () => {
    const LATER = "01900000-0000-7000-8000-0000000000a2";
    await addTicket();
    await addTicket(LATER, DAY_2);
    // The day-1 Ticket, run on day 2: 2000 input, 400 of it cache reads.
    await record(run(1), at(DAY_2, 9, 0));
    // The day-2 Ticket: 1000 input, none cached.
    await record(run(2), at(DAY_2, 10, 0), { modelCalls: [classifyCall()] }, LATER);

    expect(await cachedInputShare({ db: db(), cohort: { from: DAY_1, to: DAY_2 } })).toBe(0.2);
    expect(await cachedInputShare({ db: db(), cohort: { from: DAY_2, to: DAY_3 } })).toBe(0);
    expect(await cachedInputShare({ db: db(), cohort: { from: DAY_3 } })).toBe(0);
    // Both rules at once: the cohort's calls, by model-call time.
    expect(await cachedInputShare({ db: db(), from: DAY_1, to: DAY_2, cohort: { from: DAY_1, to: DAY_2 } })).toBe(0);
  });
});

describe("spendCapStatus", () => {
  // Two Runs: 4900µ + 3000µ = 7900µ spent, the second on another day.
  async function spend7900() {
    await addTicket();
    await record(run(1), at(DAY_1, 9, 0));
    await record(run(2), at(DAY_2, 9, 0), { modelCalls: [classifyCall()] });
  }

  it("allows model calls when no cap is set", async () => {
    await spend7900();
    expect(await spendCapStatus({ db: db(), capMicros: null })).toEqual({
      spentMicros: 7900,
      capMicros: null,
      allowed: true,
    });
  });

  it("allows model calls under the cap and at it, and stops them once spend is past it", async () => {
    await spend7900();
    expect(await spendCapStatus({ db: db(), capMicros: 10_000 })).toEqual({
      spentMicros: 7900,
      capMicros: 10_000,
      allowed: true,
    });
    expect(await spendCapStatus({ db: db(), capMicros: 7900 })).toEqual({
      spentMicros: 7900,
      capMicros: 7900,
      allowed: true,
    });
    expect(await spendCapStatus({ db: db(), capMicros: 7899 })).toEqual({
      spentMicros: 7900,
      capMicros: 7899,
      allowed: false,
    });
  });

  it("allows model calls with nothing spent, even under a zero cap", async () => {
    expect(await spendCapStatus({ db: db(), capMicros: 0 })).toEqual({
      spentMicros: 0,
      capMicros: 0,
      allowed: true,
    });
  });
});
