import { z } from "zod";

/** A USD price per 1M tokens, which must be a whole number of micro-dollars. */
const usdPer1M = z
  .number()
  .nonnegative()
  .refine((v) => Math.abs(v * 1e6 - Math.round(v * 1e6)) < 1e-6, "must be a whole number of micro-dollars");

const modelPriceSchema = z.strictObject({
  inputUsdPer1M: usdPer1M,
  cachedInputUsdPer1M: usdPer1M,
  outputUsdPer1M: usdPer1M,
});

const priceTableSchema = z.strictObject({
  /** Bump when any price changes, so recorded costs can say which prices they used. */
  version: z.string().min(1),
  /** The day the prices were checked against the provider's pricing page. */
  checkedOn: z.iso.date(),
  models: z.record(z.string().min(1), modelPriceSchema).refine((m) => Object.keys(m).length > 0, "no models"),
});

export type PriceTable = z.infer<typeof priceTableSchema>;

export function parsePriceTable(input: unknown): PriceTable {
  return priceTableSchema.parse(input);
}

/**
 * Model prices shared by the eval runner and the Run ledger. OpenAI standard tier,
 * short context (up to 272K input tokens), from https://developers.openai.com/api/docs/pricing.
 */
export const priceTable: PriceTable = parsePriceTable({
  version: "2026-12-19.1",
  checkedOn: "2026-12-19",
  models: {
    "gpt-6-luna": { inputUsdPer1M: 0.1, cachedInputUsdPer1M: 0.01, outputUsdPer1M: 0.5 },
  },
});

const tokenCount = z.number().int().nonnegative();

/** Token counts for one or more calls. `inputTokens` includes the cached ones. */
const usageSchema = z
  .object({ inputTokens: tokenCount, cachedInputTokens: tokenCount, outputTokens: tokenCount })
  .refine((u) => u.cachedInputTokens <= u.inputTokens, "cachedInputTokens exceeds inputTokens");

export type TokenUsage = z.infer<typeof usageSchema>;

export class UnknownModelError extends Error {
  constructor(modelId: string) {
    super(`No price for model ${modelId}`);
    this.name = "UnknownModelError";
  }
}

/** Throws `UnknownModelError` when the table has no price for the model. */
export function assertModelPriced(table: PriceTable, modelId: string): void {
  if (!Object.hasOwn(table.models, modelId)) throw new UnknownModelError(modelId);
}

/** A USD amount in whole micro-dollars. */
export const usdToMicros = (usd: number) => Math.round(usd * 1e6);

/**
 * Cost in whole micro-dollars (1 µ$ = $0.000001). Sums exact integer
 * micro-dollars-per-1M-tokens products and rounds once at the end.
 */
export function costMicros(table: PriceTable, modelId: string, usage: TokenUsage): number {
  assertModelPriced(table, modelId);
  const price = table.models[modelId]!;
  const u = usageSchema.parse(usage);
  const uncached = u.inputTokens - u.cachedInputTokens;
  const scaled =
    uncached * usdToMicros(price.inputUsdPer1M) +
    u.cachedInputTokens * usdToMicros(price.cachedInputUsdPer1M) +
    u.outputTokens * usdToMicros(price.outputUsdPer1M);
  return Math.round(scaled / 1_000_000);
}
