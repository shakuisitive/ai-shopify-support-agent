import { describe, expect, it } from "vitest";
import type { ModelCallRecord } from "../agent/result";
import { parsePriceTable, priceTable, UnknownModelError } from "../config/prices";
import { assertModelPriced, modelCallRow } from "./model-call-row";

const prices = parsePriceTable({
  version: "test-1",
  checkedOn: "2026-12-19",
  models: {
    "model-a": { inputUsdPer1M: 0.1, cachedInputUsdPer1M: 0.01, outputUsdPer1M: 0.5 },
    "model-b": { inputUsdPer1M: 2, cachedInputUsdPer1M: 0.1, outputUsdPer1M: 10 },
  },
});

const record = (over: Partial<ModelCallRecord> = {}): ModelCallRecord => ({
  role: "classify",
  modelId: "model-b",
  attempt: 1,
  step: null,
  usage: undefined,
  elapsedMs: 120,
  ...over,
});

describe("modelCallRow role", () => {
  it.each([
    { name: "Classify's first try", over: { role: "classify", attempt: 1, step: null }, row: { role: "classify", attempt: 1, step: null } },
    { name: "Classify's retry", over: { role: "classify", attempt: 2, step: null }, row: { role: "classify_retry", attempt: 2, step: null } },
    { name: "a first Draft step", over: { role: "draft", attempt: 1, step: 1 }, row: { role: "draft_step", attempt: 1, step: 1 } },
    { name: "a later Draft step", over: { role: "draft", attempt: 1, step: 3 }, row: { role: "draft_step", attempt: 1, step: 3 } },
    { name: "a step of the second Draft attempt", over: { role: "draft", attempt: 2, step: 2 }, row: { role: "draft_step", attempt: 2, step: 2 } },
  ] as const)("names $name", ({ over, row }) => {
    expect(modelCallRow(prices, record(over))).toMatchObject(row);
  });
});

/** The usage shape `runAgent` records: the SDK's per-call report, as `generateText` gives it. */
const callUsage = (over: {
  input?: number;
  noCache?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  text?: number;
  reasoning?: number;
  raw?: Record<string, unknown>;
}) => ({
  inputTokens: over.input,
  inputTokenDetails: { noCacheTokens: over.noCache, cacheReadTokens: over.cacheRead, cacheWriteTokens: over.cacheWrite },
  outputTokens: over.output,
  outputTokenDetails: { textTokens: over.text, reasoningTokens: over.reasoning },
  totalTokens: undefined,
  ...(over.raw ? { raw: over.raw } : {}),
});

const counts = ({ inputUncached, inputCacheRead, inputCacheWrite, outputText, outputReasoning }: ReturnType<typeof modelCallRow>) => ({
  inputUncached,
  inputCacheRead,
  inputCacheWrite,
  outputText,
  outputReasoning,
});

describe("modelCallRow token counts", () => {
  it.each([
    {
      name: "every field reported",
      usage: callUsage({ input: 100, noCache: 70, cacheRead: 20, cacheWrite: 10, output: 30, text: 25, reasoning: 5 }),
      counts: { inputUncached: 70, inputCacheRead: 20, inputCacheWrite: 10, outputText: 25, outputReasoning: 5 },
    },
    {
      name: "missing cache and reasoning fields, read as 0",
      usage: callUsage({ input: 100, noCache: 100, output: 30, text: 30 }),
      counts: { inputUncached: 100, inputCacheRead: 0, inputCacheWrite: 0, outputText: 30, outputReasoning: 0 },
    },
    {
      name: "a missing uncached count, worked out from the total less the cache reads and writes",
      usage: callUsage({ input: 100, cacheRead: 20, cacheWrite: 10, output: 30, text: 30 }),
      counts: { inputUncached: 70, inputCacheRead: 20, inputCacheWrite: 10, outputText: 30, outputReasoning: 0 },
    },
    {
      name: "a missing uncached count with no cache fields, the whole total",
      usage: callUsage({ input: 100, output: 30, text: 30 }),
      counts: { inputUncached: 100, inputCacheRead: 0, inputCacheWrite: 0, outputText: 30, outputReasoning: 0 },
    },
    {
      name: "a missing text count, worked out from the output total less the reasoning",
      usage: callUsage({ input: 100, noCache: 100, output: 30, reasoning: 5 }),
      counts: { inputUncached: 100, inputCacheRead: 0, inputCacheWrite: 0, outputText: 25, outputReasoning: 5 },
    },
    {
      name: "a report of zero tokens as present",
      usage: callUsage({ input: 0, output: 0 }),
      counts: { inputUncached: 0, inputCacheRead: 0, inputCacheWrite: 0, outputText: 0, outputReasoning: 0 },
    },
    {
      name: "the provider's nested shape",
      usage: {
        inputTokens: { total: 100, noCache: undefined, cacheRead: 20, cacheWrite: 10 },
        outputTokens: { total: 30, text: 25, reasoning: 5 },
      },
      counts: { inputUncached: 70, inputCacheRead: 20, inputCacheWrite: 10, outputText: 25, outputReasoning: 5 },
    },
  ])("reads $name", ({ usage, counts: expected }) => {
    const row = modelCallRow(prices, record({ usage }));
    expect(counts(row)).toEqual(expected);
    expect(row.usageMissing).toBe(false);
  });

  it("keeps the usage object exactly as reported, the provider's raw report included", () => {
    const usage = callUsage({ input: 100, noCache: 100, output: 30, text: 30, raw: { input_tokens: 100, service_tier: "default" } });
    expect(modelCallRow(prices, record({ usage })).rawUsage).toEqual(usage);
  });
});

describe("modelCallRow cost", () => {
  // model-b: $2 input, $0.10 cached input, $10 output per 1M tokens, so 2, 0.1 and 10 µ$ a token.
  it.each([
    { name: "uncached input at the input price", modelId: "model-b", usage: callUsage({ input: 1_000, noCache: 1_000 }), costMicros: 2_000 },
    { name: "cache reads at the cached-input price", modelId: "model-b", usage: callUsage({ input: 1_000, noCache: 0, cacheRead: 1_000 }), costMicros: 100 },
    { name: "cache writes at the input price", modelId: "model-b", usage: callUsage({ input: 1_000, noCache: 0, cacheWrite: 1_000 }), costMicros: 2_000 },
    { name: "text output at the output price", modelId: "model-b", usage: callUsage({ output: 100, text: 100 }), costMicros: 1_000 },
    { name: "reasoning output at the output price", modelId: "model-b", usage: callUsage({ output: 100, text: 0, reasoning: 100 }), costMicros: 1_000 },
    {
      // 70 × 2 + 20 × 0.1 + 10 × 2 + 25 × 10 + 5 × 10 = 140 + 2 + 20 + 250 + 50.
      name: "every kind of token together",
      modelId: "model-b",
      usage: callUsage({ input: 100, noCache: 70, cacheRead: 20, cacheWrite: 10, output: 30, text: 25, reasoning: 5 }),
      costMicros: 462,
    },
    {
      // model-a: 7 × 0.1 µ$ + 3 × 0.5 µ$ = 2.2 µ$; rounding each part first would give 1 + 2 = 3.
      name: "a fractional total rounded once for the call",
      modelId: "model-a",
      usage: callUsage({ input: 7, noCache: 7, output: 3, text: 3 }),
      costMicros: 2,
    },
    { name: "half a micro-dollar rounded up", modelId: "model-a", usage: callUsage({ input: 5, noCache: 5 }), costMicros: 1 },
  ])("prices $name", ({ modelId, usage, costMicros }) => {
    expect(modelCallRow(prices, record({ modelId, usage }))).toMatchObject({ costMicros, priceTableVersion: "test-1" });
  });

  it("refuses a model missing from the price table, with or without usage", () => {
    expect(() => modelCallRow(prices, record({ modelId: "model-z", usage: callUsage({ input: 1, noCache: 1 }) }))).toThrow(UnknownModelError);
    expect(() => modelCallRow(prices, record({ modelId: "model-z", usage: undefined }))).toThrow(UnknownModelError);
  });
});

describe("modelCallRow with no usage reported", () => {
  it("counts nothing, costs nothing and says the usage is missing", () => {
    expect(modelCallRow(prices, record({ usage: undefined, elapsedMs: null }))).toEqual({
      role: "classify",
      attempt: 1,
      step: null,
      modelId: "model-b",
      inputUncached: 0,
      inputCacheRead: 0,
      inputCacheWrite: 0,
      outputText: 0,
      outputReasoning: 0,
      usageMissing: true,
      rawUsage: null,
      elapsedMs: null,
      costMicros: 0,
      priceTableVersion: "test-1",
    });
  });

  it("treats a usage report with every count left out as missing, keeping the report as given", () => {
    const usage = callUsage({ raw: { note: "no usage" } });
    expect(modelCallRow(prices, record({ usage }))).toMatchObject({
      inputUncached: 0,
      inputCacheRead: 0,
      inputCacheWrite: 0,
      outputText: 0,
      outputReasoning: 0,
      usageMissing: true,
      rawUsage: usage,
      costMicros: 0,
    });
  });
});

describe("assertModelPriced", () => {
  it("returns quietly for the app's model in the shared price table", () => {
    expect(() => assertModelPriced(priceTable, "gpt-6-luna")).not.toThrow();
  });

  it("refuses a model the table has no price for", () => {
    expect(() => assertModelPriced(priceTable, "gpt-unpriced")).toThrow(UnknownModelError);
    expect(() => assertModelPriced(priceTable, "constructor")).toThrow(UnknownModelError);
  });
});
