import { describe, expect, it } from "vitest";
import { EnvError } from "../config/env";
import { parsePriceTable, priceTable } from "../config/prices";
import { assertConfiguredModelPriced } from "./model-price-check";

describe("assertConfiguredModelPriced", () => {
  it("passes for the default model in the shared price table", () => {
    expect(() => assertConfiguredModelPriced(priceTable, "gpt-6-luna")).not.toThrow();
  });

  it("names MODEL_ID when the model has no price", () => {
    const table = parsePriceTable({
      version: "test.1",
      checkedOn: "2026-12-19",
      models: { "priced-model": { inputUsdPer1M: 1, cachedInputUsdPer1M: 0.1, outputUsdPer1M: 2 } },
    });
    let err: unknown;
    try {
      assertConfiguredModelPriced(table, "unpriced-model");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EnvError);
    expect((err as EnvError).variables).toEqual(["MODEL_ID"]);
    expect((err as EnvError).message).toContain("no price");
  });
});
