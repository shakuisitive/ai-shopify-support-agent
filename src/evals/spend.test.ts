import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parsePriceTable } from "../config/prices";
import { appendSpend, capMicrosOf, DEMO_RUN_USAGE, estimateRunUsage, projectCostMicros, readHandReruns, readSpendTotalMicros } from "./spend";

const prices = parsePriceTable({
  version: "test.1",
  checkedOn: "2026-12-19",
  models: { "gpt-6-luna": { inputUsdPer1M: 0.1, cachedInputUsdPer1M: 0.01, outputUsdPer1M: 0.5 } },
});

describe("estimateRunUsage", () => {
  it("is the mean usage of the recorded Runs, rounded up to whole tokens", () => {
    const estimate = estimateRunUsage([
      { inputTokens: 2000, cachedInputTokens: 0, outputTokens: 100 },
      { inputTokens: 3001, cachedInputTokens: 1000, outputTokens: 300 },
    ]);

    expect(estimate).toEqual({ source: "cache", runs: 2, usage: { inputTokens: 2501, cachedInputTokens: 500, outputTokens: 200 } });
  });

  it("falls back to the recorded demo average when nothing is recorded", () => {
    expect(estimateRunUsage([])).toEqual({ source: "demo", runs: 0, usage: DEMO_RUN_USAGE });
    // 21,114 input and 1,471 output tokens over the demo's 9 Runs, none cached.
    expect(DEMO_RUN_USAGE).toEqual({ inputTokens: 2346, cachedInputTokens: 0, outputTokens: 164 });
  });
});

describe("projectCostMicros", () => {
  it("prices the Runs not in the cache at the per-Run estimate", () => {
    const usage = { inputTokens: 2500, cachedInputTokens: 500, outputTokens: 200 };
    // 4 Runs: 8,000 uncached input at $0.10/1M, 2,000 cached at $0.01/1M, 800 output at $0.50/1M.
    expect(projectCostMicros({ prices, modelId: "gpt-6-luna", uncachedRuns: 4, perRun: usage })).toBe(800 + 20 + 400);
  });

  it("projects 15 uncached smoke Runs at the demo average to under half a cent", () => {
    expect(projectCostMicros({ prices, modelId: "gpt-6-luna", uncachedRuns: 15, perRun: DEMO_RUN_USAGE })).toBe(3519 + 1230);
  });

  it("projects nothing when every Run is cached", () => {
    expect(projectCostMicros({ prices, modelId: "gpt-6-luna", uncachedRuns: 0, perRun: DEMO_RUN_USAGE })).toBe(0);
  });
});

describe("capMicrosOf", () => {
  it("turns a USD cap into micro-dollars, and no setting into no cap", () => {
    expect(capMicrosOf(1)).toBe(1_000_000);
    expect(capMicrosOf(0.015)).toBe(15_000);
    expect(capMicrosOf(undefined)).toBeUndefined();
  });
});

describe("the spend ledger", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "spend-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const entry = (costMicros: number) => ({
    at: "2026-12-19T12:00:00.000Z",
    cacheMode: "live" as const,
    modelId: "gpt-6-luna",
    priceTableVersion: "test.1",
    cases: 15,
    modelCalls: 3,
    usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10 },
    costMicros,
    forced: false,
  });

  it("totals nothing before the first run", () => {
    expect(readSpendTotalMicros(join(dir, ".spend", "ledger.jsonl"))).toBe(0);
  });

  it("appends one line per run, creating the folder, and totals them", () => {
    const file = join(dir, ".spend", "ledger.jsonl");
    appendSpend(file, entry(1200));
    appendSpend(file, entry(35));

    expect(readFileSync(file, "utf8").trimEnd().split("\n")).toHaveLength(2);
    expect(readSpendTotalMicros(file)).toBe(1235);
  });

  it("refuses a ledger with a line it cannot read rather than undercount", () => {
    const file = join(dir, "ledger.jsonl");
    writeFileSync(file, `${JSON.stringify(entry(10))}\nnot json\n`);

    expect(() => readSpendTotalMicros(file)).toThrow(/line 2/);
  });
});

describe("readHandReruns", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "spend-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const entry = (at: string, cacheMode: "live" | "fresh", caseIds?: string[]) => ({
    at,
    cacheMode,
    modelId: "gpt-6-luna",
    priceTableVersion: "test.1",
    cases: caseIds?.length ?? 15,
    ...(caseIds === undefined ? {} : { caseIds }),
    modelCalls: 3,
    usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10 },
    costMicros: 40,
    forced: false,
  });

  it("lists the fresh runs after a time, with the cases each re-ran and its cost", () => {
    const file = join(dir, "ledger.jsonl");
    appendSpend(file, entry("2026-12-19T12:00:00.000Z", "fresh", ["bob-torn-apron"]));
    appendSpend(file, entry("2026-12-21T12:00:00.000Z", "live", ["bob-torn-apron"]));
    appendSpend(file, entry("2026-12-22T12:00:00.000Z", "fresh", ["bob-two-mugs"]));
    appendSpend(file, entry("2026-12-23T12:00:00.000Z", "fresh"));

    expect(readHandReruns(file, "2026-12-20T00:00:00.000Z")).toEqual([
      { at: "2026-12-22T12:00:00.000Z", caseIds: ["bob-two-mugs"], costMicros: 40 },
      { at: "2026-12-23T12:00:00.000Z", caseIds: null, costMicros: 40 },
    ]);
    expect(readHandReruns(file, null)).toHaveLength(3);
  });

  it("lists nothing before the first run", () => {
    expect(readHandReruns(join(dir, "ledger.jsonl"), null)).toEqual([]);
  });
});
