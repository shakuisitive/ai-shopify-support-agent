import { describe, expect, it } from "vitest";
import type { AgentResult, ModelCallRecord } from "../agent/result";
import { cannedResult, customerWrites, refundResult, runWith } from "../approval/testing/canned-runs";
import { useTestDb } from "../db/testing/test-db";
import { resetTicketData } from "../inbox/reset";
import { costForTickets } from "../ledger/runs";
import { dayRange, presetRange, RANGE_PRESETS, type RangePreset } from "./day-range";
import { opsFigures } from "./figures";

const db = useTestDb();
const NEW_YORK = "America/New_York";
const FEE_MICROS = 990_000;
// 18:00 on 2026-12-27 in New York.
const NOW = new Date("2026-12-27T23:00:00.000Z");
const storeTime = (iso: string) => new Date(Temporal.PlainDateTime.from(iso).toZonedDateTime(NEW_YORK).epochMilliseconds);

const rangeFigures = (preset: RangePreset) =>
  opsFigures({ db: db(), cohort: presetRange(preset, NOW, NEW_YORK), now: NOW, timeZone: NEW_YORK, saasFeeMicros: FEE_MICROS });

const dayFigures = (date: string) =>
  opsFigures({ db: db(), cohort: dayRange(date, NEW_YORK), now: NOW, timeZone: NEW_YORK, saasFeeMicros: FEE_MICROS });

/** 1000 uncached input tokens and 100 output tokens on gpt-6-luna. */
const classifyCall: ModelCallRecord = {
  role: "classify",
  modelId: "gpt-6-luna",
  attempt: 1,
  step: null,
  usage: {
    inputTokens: 1000,
    inputTokenDetails: { noCacheTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: undefined },
    outputTokens: 100,
    outputTokenDetails: { textTokens: 100, reasoningTokens: 0 },
    totalTokens: 1100,
  },
  elapsedMs: 500,
};

/** A Run that called the model once and handed the Ticket to the Operator, with no Actions to wait on. */
const escalated = (): AgentResult =>
  cannedResult({ route: "escalate", reasonCodes: ["low_confidence"], draft: null, modelCalls: [classifyCall] });

/**
 * A Ticket today, one at the very start of the 7 days, one just before them, one at the start of
 * the 30 days and one long before, each with a Run that called the model; then the oldest one's
 * customer writes again today and it gets a second Run, so today's spend incurred is more than
 * what today's Tickets cost.
 */
async function history(): Promise<string[]> {
  const opened: [string, string][] = [
    ["range-today", "2026-12-27T09:00"],
    ["range-7d-start", "2026-12-21T00:00"],
    ["range-before-7d", "2026-12-20T23:59"],
    ["range-30d-start", "2026-11-28T00:00"],
    ["range-long-ago", "2025-06-01T12:00"],
  ];
  const ids: string[] = [];
  for (const [thread, when] of opened) {
    const ticketId = await customerWrites(db(), thread, storeTime(when));
    await runWith(db(), ticketId, thread === "range-today" ? refundResult : escalated, new Date(storeTime(when).getTime() + 60_000));
    ids.push(ticketId);
  }
  await customerWrites(db(), "range-long-ago", storeTime("2026-12-27T10:00"));
  await runWith(db(), ids[4]!, escalated, storeTime("2026-12-27T10:01"));
  return ids;
}

describe("opsFigures over a dashboard range", () => {
  it("makes Today equal today's daily report, figure for figure", async () => {
    await history();
    const today = await rangeFigures("today");
    expect(today.volume.tickets).toBe(1);
    expect(today.spendIncurredMicros).toBeGreaterThan(today.cost.totalMicros);
    expect(today).toEqual(await dayFigures("2026-12-27"));
  });

  it("counts the Tickets whose first Message arrived on the range's calendar days", async () => {
    await history();
    expect((await rangeFigures("7d")).volume.tickets).toBe(2);
    expect((await rangeFigures("30d")).volume.tickets).toBe(4);
  });

  it("covers every Ticket in All time, however long ago it arrived", async () => {
    const ids = await history();
    const all = await rangeFigures("all");
    expect(all.volume).toEqual({ tickets: 5, inboundMessages: 6, runs: 6 });
    const { auto_resolved, approved, edited, operator_handled, still_open, no_resolution } = all.resolution;
    expect(auto_resolved + approved + edited + operator_handled + still_open + no_resolution).toBe(5);
    expect(all.cost.totalMicros).toBe(await costForTickets({ db: db(), ticketIds: ids }));
    expect(all.cost.totalMicros).toBeGreaterThan(0);
    // With no Ticket created before the range, model-call time and cohort agree on every call.
    expect(all.spendIncurredMicros).toBe(all.cost.totalMicros);
  });

  it("reads every range as zero after tickets:reset", async () => {
    await history();
    await resetTicketData({ db: db(), adapter: null, now: NOW });
    const empty = await dayFigures("2026-12-27");
    expect(empty.volume.tickets).toBe(0);
    for (const preset of RANGE_PRESETS) {
      expect(await rangeFigures(preset)).toEqual(empty);
    }
  });
});
