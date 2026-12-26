import type { ModelCallRecord } from "../agent/result";
import { assertModelPriced, costMicros, type PriceTable } from "../config/prices";

export { assertModelPriced };

export type ModelCallRowRole = "classify" | "classify_retry" | "draft_step";

/** A call's tokens, split the way they are priced. */
export interface TokenSplit {
  inputUncached: number;
  inputCacheRead: number;
  inputCacheWrite: number;
  outputText: number;
  outputReasoning: number;
}

/** One model call as the Run ledger stores it. */
export interface ModelCallRow extends TokenSplit {
  role: ModelCallRowRole;
  attempt: number;
  /** The call's place within its Draft attempt, from 1. Null for Classify. */
  step: number | null;
  modelId: string;
  /** True when the call reported no token counts; every count and the cost are then 0. */
  usageMissing: boolean;
  /** The usage object exactly as the call reported it, provider `raw` included. Null when there was none. */
  rawUsage: unknown;
  elapsedMs: number | null;
  /** Whole micro-dollars, rounded once for the call. */
  costMicros: number;
  priceTableVersion: string;
}

/** A whole, non-negative token count, or undefined when the provider left it out. */
const tokenCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

const prop = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * Picks the token counts out of a usage report in either shape the SDK uses: the per-call report
 * `generateText` gives (`inputTokens` a number, details under `inputTokenDetails` and
 * `outputTokenDetails`), which is what `runAgent` records, or the provider's nested one
 * (`inputTokens.{ total, noCache, cacheRead, cacheWrite }`, `outputTokens.{ total, text, reasoning }`).
 */
function reportedCounts(usage: unknown) {
  const input = prop(usage, "inputTokens");
  const output = prop(usage, "outputTokens");
  const nested = typeof input === "object" || typeof output === "object";
  const inputDetails = prop(usage, "inputTokenDetails");
  const outputDetails = prop(usage, "outputTokenDetails");
  const counts = nested
    ? {
        inputTotal: prop(input, "total"),
        noCache: prop(input, "noCache"),
        cacheRead: prop(input, "cacheRead"),
        cacheWrite: prop(input, "cacheWrite"),
        outputTotal: prop(output, "total"),
        text: prop(output, "text"),
        reasoning: prop(output, "reasoning"),
      }
    : {
        inputTotal: input,
        noCache: prop(inputDetails, "noCacheTokens"),
        cacheRead: prop(inputDetails, "cacheReadTokens"),
        cacheWrite: prop(inputDetails, "cacheWriteTokens"),
        outputTotal: output,
        text: prop(outputDetails, "textTokens"),
        reasoning: prop(outputDetails, "reasoningTokens"),
      };
  return Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, tokenCount(v)])) as Record<
    keyof typeof counts,
    number | undefined
  >;
}

/**
 * The call's token split, or null when the report holds no count at all. A count the provider left
 * out is 0, except that a missing uncached input count is the input total less the cache reads and
 * writes, and a missing text output count is the output total less the reasoning.
 */
function tokenSplit(usage: unknown): TokenSplit | null {
  const c = reportedCounts(usage);
  if (Object.values(c).every((v) => v === undefined)) return null;
  const inputCacheRead = c.cacheRead ?? 0;
  const inputCacheWrite = c.cacheWrite ?? 0;
  const outputReasoning = c.reasoning ?? 0;
  return {
    inputUncached: c.noCache ?? Math.max(0, (c.inputTotal ?? 0) - inputCacheRead - inputCacheWrite),
    inputCacheRead,
    inputCacheWrite,
    outputText: c.text ?? Math.max(0, (c.outputTotal ?? 0) - outputReasoning),
    outputReasoning,
  };
}

const NO_TOKENS: TokenSplit = { inputUncached: 0, inputCacheRead: 0, inputCacheWrite: 0, outputText: 0, outputReasoning: 0 };

function roleOf(record: ModelCallRecord): ModelCallRowRole {
  if (record.role === "draft") return "draft_step";
  return record.attempt === 1 ? "classify" : "classify_retry";
}

/** Turns one `runAgent` model-call record into its ledger row, priced from the given table. Throws for an unpriced model. */
export function modelCallRow(prices: PriceTable, record: ModelCallRecord): ModelCallRow {
  assertModelPriced(prices, record.modelId);
  const reported = record.usage === undefined || record.usage === null ? null : record.usage;
  const split = reported === null ? null : tokenSplit(reported);
  const tokens = split ?? NO_TOKENS;
  return {
    role: roleOf(record),
    attempt: record.attempt,
    step: record.step,
    modelId: record.modelId,
    ...tokens,
    usageMissing: split === null,
    rawUsage: reported,
    elapsedMs: record.elapsedMs,
    // Cache writes are charged as ordinary input: the price table has no write price.
    costMicros: costMicros(prices, record.modelId, {
      inputTokens: tokens.inputUncached + tokens.inputCacheRead + tokens.inputCacheWrite,
      cachedInputTokens: tokens.inputCacheRead,
      outputTokens: tokens.outputText + tokens.outputReasoning,
    }),
    priceTableVersion: prices.version,
  };
}
