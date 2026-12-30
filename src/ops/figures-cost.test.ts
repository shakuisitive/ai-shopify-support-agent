import { randomUUIDv7 } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AgentResult, ModelCallRecord } from "../agent/result";
import { cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { priceTable } from "../config/prices";
import { useTestDb } from "../db/testing/test-db";
import { costForTickets, getRun, recordRun } from "../ledger/runs";
import { dayRange } from "./day-range";
import { opsFigures } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
// 10:00 on 2026-12-30 in New York; the day before and the day after.
const DAY = new Date("2026-12-30T15:00:00.000Z");
const DAY_BEFORE = new Date("2026-12-29T15:00:00.000Z");
const later = (from: Date, minutes: number) => new Date(from.getTime() + minutes * 60_000);

let threads = 0;
const nextThread = () => `cost-${(threads += 1)}`;

/** 1000 input tokens on gpt-6-luna, 250 of them read from the cache, and 100 output tokens. */
const classifyCall: ModelCallRecord = {
  role: "classify",
  modelId: "gpt-6-luna",
  attempt: 1,
  step: null,
  usage: {
    inputTokens: 1000,
    inputTokenDetails: { noCacheTokens: 750, cacheReadTokens: 250, cacheWriteTokens: undefined },
    outputTokens: 100,
    outputTokenDetails: { textTokens: 100, reasoningTokens: 0 },
    totalTokens: 1100,
  },
  elapsedMs: 500,
};

const escalated = (): AgentResult =>
  cannedResult({ route: "escalate", reasonCodes: ["low_confidence"], draft: null, modelCalls: [classifyCall] });

const budgetExhausted = (): AgentResult =>
  cannedResult({ outcome: "budget_exhausted", route: "escalate", reasonCodes: ["budget_exhausted"], draft: null, modelCalls: [] });

/** Records a Run on the Ticket starting at `at`; returns its stored cost. */
async function recorded(ticketId: string, at: Date, result: AgentResult | { outcome: "error"; retryable: boolean }): Promise<number> {
  const { costMicros } = await recordRun({
    db: db(),
    runId: randomUUIDv7(),
    ticketId,
    result,
    startedAt: at,
    finishedAt: at,
    attempt: 1,
    trace: null,
    prices: priceTable,
  });
  return costMicros;
}

/** A refund plan on a new Ticket, withdrawn when the customer writes again before it is approved. Returns the Ticket and the Run's cost. */
async function withdrawnPlan(writtenAt: Date) {
  const thread = nextThread();
  const ticketId = await customerWrites(db(), thread, writtenAt);
  const runId = await runWith(db(), ticketId, refundResult, later(writtenAt, 1));
  await customerWrites(db(), thread, later(writtenAt, 5));
  return { ticketId, costMicros: (await getRun({ db: db(), runId }))!.costMicros };
}

const figuresFor = (date: string) =>
  opsFigures({ db: db(), cohort: dayRange(date, NEW_YORK), now: new Date("2027-01-15T12:00:00Z"), timeZone: NEW_YORK, saasFeeMicros: null });

describe("opsFigures: Cost", () => {
  it("shows nothing to divide on a day with no Tickets", async () => {
    expect((await figuresFor("2026-12-30")).cost).toEqual({
      totalMicros: 0,
      perTicketMicros: null,
      perRunMicros: null,
      runsWithModelCalls: 0,
      withdrawnMicros: 0,
      cachedInputShare: 0,
      inputTokenTotal: 0,
    });
  });

  it("totals the cohort's stored Run costs, the same as the per-Ticket sum, with the means over Tickets and over Runs that called the model", async () => {
    const first = await customerWrites(db(), nextThread(), DAY);
    const second = await customerWrites(db(), nextThread(), later(DAY, 60));
    const a = await recorded(first, later(DAY, 1), escalated());
    // An error Run and a budget-exhausted Run cost nothing and don't pull the per-Run mean down.
    await recorded(first, later(DAY, 2), { outcome: "error", retryable: true });
    await recorded(second, later(DAY, 61), budgetExhausted());
    // Run again three days later: still the cohort's cost.
    const b = await recorded(second, later(DAY, 3 * 24 * 60), escalated());

    const { cost, volume } = await figuresFor("2026-12-30");

    expect(volume).toMatchObject({ tickets: 2, runs: 4 });
    expect(cost.totalMicros).toBe(a + b);
    expect(cost.totalMicros).toBe(await costForTickets({ db: db(), ticketIds: [first, second] }));
    expect(cost.runsWithModelCalls).toBe(2);
    expect(cost.perTicketMicros).toBe(Math.round((a + b) / 2));
    expect(cost.perRunMicros).toBe(Math.round((a + b) / 2));
  });

  it("rounds the means to whole micro-dollars", async () => {
    // Three Tickets, one of them run once.
    const [ticketId] = [
      await customerWrites(db(), nextThread(), DAY),
      await customerWrites(db(), nextThread(), later(DAY, 10)),
      await customerWrites(db(), nextThread(), later(DAY, 20)),
    ];
    const a = await recorded(ticketId!, later(DAY, 31), escalated());

    const { cost } = await figuresFor("2026-12-30");

    expect(a % 3).not.toBe(0);
    expect(cost.perTicketMicros).toBe(Math.round(a / 3));
    expect(Number.isInteger(cost.perTicketMicros)).toBe(true);
    expect(cost.perRunMicros).toBe(a);
  });

  it("shows no per-Run mean when no Run called the model", async () => {
    const ticketId = await customerWrites(db(), nextThread(), DAY);
    await recorded(ticketId, later(DAY, 1), { outcome: "error", retryable: true });
    await recorded(ticketId, later(DAY, 2), budgetExhausted());

    const { cost } = await figuresFor("2026-12-30");

    expect(cost).toMatchObject({ totalMicros: 0, perTicketMicros: 0, perRunMicros: null, runsWithModelCalls: 0 });
  });

  it("counts a budget-exhausted Run that did call the model toward the per-Run mean", async () => {
    const ticketId = await customerWrites(db(), nextThread(), DAY);
    const a = await recorded(ticketId, later(DAY, 1), escalated());
    // Ran out of budget after its first call: it cost something, so it is a Run that called the model.
    const b = await recorded(ticketId, later(DAY, 2), cannedResult({ ...budgetExhausted(), modelCalls: [classifyCall] }));

    const { cost } = await figuresFor("2026-12-30");

    expect(b).toBeGreaterThan(0);
    expect(cost.runsWithModelCalls).toBe(2);
    expect(cost.perRunMicros).toBe(Math.round((a + b) / 2));
  });

  it("counts withdrawn Runs' spend for the cohort's Tickets only, whenever they ran, and keeps it in the total", async () => {
    const today = await withdrawnPlan(DAY);
    await withdrawnPlan(DAY_BEFORE);
    const kept = await customerWrites(db(), nextThread(), later(DAY, 30));
    const keptCost = await recorded(kept, later(DAY, 31), escalated());

    const { cost } = await figuresFor("2026-12-30");

    expect(today.costMicros).toBeGreaterThan(0);
    expect(cost.withdrawnMicros).toBe(today.costMicros);
    expect(cost.totalMicros).toBe(today.costMicros + keptCost);
  });

  it("gives the cached share of the cohort's input tokens", async () => {
    const ticketId = await customerWrites(db(), nextThread(), DAY);
    await recorded(ticketId, later(DAY, 1), escalated());
    await recorded(ticketId, later(DAY, 2), escalated());
    // Another day's Ticket with no cache reads, run on this day: not the cohort's.
    const older = await customerWrites(db(), nextThread(), DAY_BEFORE);
    await recorded(older, later(DAY, 3), cannedResult({ modelCalls: [{ ...classifyCall, usage: { ...classifyCall.usage!, inputTokenDetails: { noCacheTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: undefined } } }] }));

    const { cost } = await figuresFor("2026-12-30");

    expect(cost.cachedInputShare).toBe(0.25);
    expect(cost.inputTokenTotal).toBe(2000);
  });

  it("differs from the spend incurred this day when an older Ticket gets a Run today", async () => {
    const ticketId = await customerWrites(db(), nextThread(), DAY);
    const todays = await recorded(ticketId, later(DAY, 1), escalated());
    const older = await customerWrites(db(), nextThread(), DAY_BEFORE);
    const olderRunToday = await recorded(older, later(DAY, 2), escalated());

    const figures = await figuresFor("2026-12-30");

    expect(figures.cost.totalMicros).toBe(todays);
    expect(figures.spendIncurredMicros).toBe(todays + olderRunToday);
  });
});
