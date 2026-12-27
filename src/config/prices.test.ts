import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL_ID } from "./eval-env";
import { costMicros, parsePriceTable, priceTable, UnknownModelError } from "./prices";

const table = parsePriceTable({
  version: "test-1",
  checkedOn: "2026-12-19",
  models: {
    "model-a": { inputUsdPer1M: 0.1, cachedInputUsdPer1M: 0.01, outputUsdPer1M: 0.5 },
    "model-b": { inputUsdPer1M: 2, cachedInputUsdPer1M: 0.1, outputUsdPer1M: 10 },
  },
});

describe("costMicros", () => {
  it("prices a million of each kind of token at the listed rate", () => {
    expect(costMicros(table, "model-b", { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 })).toBe(2_000_000);
    expect(costMicros(table, "model-b", { inputTokens: 0, cachedInputTokens: 0, outputTokens: 1_000_000 })).toBe(10_000_000);
    expect(costMicros(table, "model-b", { inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 0 })).toBe(100_000);
  });

  it("charges cached input tokens at the cached rate and the rest of the input at the full rate", () => {
    // 4,000 input of which 3,000 cached, 500 output on model-a:
    // 1,000 × $0.10/1M = 100 µ$, 3,000 × $0.01/1M = 30 µ$, 500 × $0.50/1M = 250 µ$.
    expect(costMicros(table, "model-a", { inputTokens: 4_000, cachedInputTokens: 3_000, outputTokens: 500 })).toBe(380);
  });

  it("rounds a fractional micro-dollar total to the nearest whole one, once", () => {
    // 7 × 0.1 µ$ + 3 × 0.5 µ$ = 2.2 µ$; rounding each part first would give 1 + 2 = 3.
    expect(costMicros(table, "model-a", { inputTokens: 7, cachedInputTokens: 0, outputTokens: 3 })).toBe(2);
    // 5 × 0.1 µ$ = 0.5 µ$ rounds up.
    expect(costMicros(table, "model-a", { inputTokens: 5, cachedInputTokens: 0, outputTokens: 0 })).toBe(1);
  });

  it("costs nothing for no tokens", () => {
    expect(costMicros(table, "model-a", { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })).toBe(0);
  });

  it("refuses a model missing from the table", () => {
    expect(() => costMicros(table, "constructor", { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 })).toThrow(UnknownModelError);
    expect(() => costMicros(table, "model-z", { inputTokens: 1, cachedInputTokens: 0, outputTokens: 0 })).toThrow(
      UnknownModelError,
    );
  });

  it("refuses usage that cannot be real", () => {
    const bad = [
      { inputTokens: 10, cachedInputTokens: 11, outputTokens: 0 },
      { inputTokens: -1, cachedInputTokens: 0, outputTokens: 0 },
      { inputTokens: 1.5, cachedInputTokens: 0, outputTokens: 0 },
    ];
    for (const usage of bad) expect(() => costMicros(table, "model-a", usage)).toThrow();
  });
});

describe("parsePriceTable", () => {
  it("rejects a negative price, a missing check date and an empty model list", () => {
    const model = { inputUsdPer1M: 1, cachedInputUsdPer1M: 0.1, outputUsdPer1M: 4 };
    expect(() =>
      parsePriceTable({ version: "v", checkedOn: "2026-12-19", models: { m: { ...model, outputUsdPer1M: -1 } } }),
    ).toThrow();
    expect(() => parsePriceTable({ version: "v", models: { m: model } })).toThrow();
    expect(() => parsePriceTable({ version: "v", checkedOn: "2026-12-19", models: {} })).toThrow();
  });

  it("rejects a price finer than a micro-dollar per 1M tokens", () => {
    expect(() =>
      parsePriceTable({
        version: "v",
        checkedOn: "2026-12-19",
        models: { m: { inputUsdPer1M: 0.0000001, cachedInputUsdPer1M: 0, outputUsdPer1M: 1 } },
      }),
    ).toThrow();
  });
});

describe("priceTable", () => {
  it("prices the default eval model", () => {
    expect(priceTable.models[DEFAULT_MODEL_ID]).toBeDefined();
  });
});
