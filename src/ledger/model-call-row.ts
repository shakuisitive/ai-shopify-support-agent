import type { ModelCallRecord } from "../agent/result";
import { costMicros, UnknownModelError, type PriceTable } from "../config/prices";

export const MODEL_CALL_ROLES = ["classify", "classify_retry", "draft_step"] as const;
export type ModelCallRowRole = (typeof MODEL_CALL_ROLES)[number];

/** One model call as the Run ledger stores it. */
export interface ModelCallRow {
  role: ModelCallRowRole;
  attempt: number;
  /** The call's place within its Draft attempt, from 1. Null for Classify. */
  step: number | null;
  modelId: string;
  inputUncached: number;
  inputCacheRead: number;
  inputCacheWrite: number;
  outputText: number;
  outputReasoning: number;
  /** True when the call reported no usage; every count and the cost are then 0. */
  usageMissing: boolean;
  /** The usage object exactly as the call reported it, provider `raw` included. Null when there was none. */
  rawUsage: unknown;
  elapsedMs: number | null;
  /** Whole micro-dollars, rounded once for the call. */
  costMicros: number;
  priceTableVersion: string;
}

interface TokenSplit {
  inputUncached: number;
  inputCacheRead: number;
  inputCacheWrite: number;
  outputText: number;
  outputReasoning: number;
}

/** A whole, non-negative count, or undefined when the provider left it out. */
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * Reads a usage report in either shape the SDK uses: the per-call report `generateText` gives
 * (`inputTokens` a number, details under `inputTokenDetails` and `outputTokenDetails`), which is
 * what `runAgent` records, or the provider's nested one (`inputTokens.{ total, noCache, cacheRead,
 * cacheWrite }`, `outputTokens.{ total, text, reasoning }`). A count the provider left out is 0,
 * except that a missing uncached input count is the input total less the cache reads and writes,
 * and a missing text output count is the output total less the reasoning.
 */
function tokenSplit(usage: unknown): TokenSplit {
  const input = field(usage, "inputTokens");
  const output = field(usage, "outputTokens");
  const nested = typeof input === "object" || typeof output === "object";
  const raw = nested
    ? {
        inputTotal: field(input, "total"),
        noCache: field(input, "noCache"),
        cacheRead: field(input, "cacheRead"),
        cacheWrite: field(input, "cacheWrite"),
        outputTotal: field(output, "total"),
        text: field(output, "text"),
        reasoning: field(output, "reasoning"),
      }
    : {
        inputTotal: input,
        noCache: field(field(usage, "inputTokenDetails"), "noCacheTokens"),
        cacheRead: field(field(usage, "inputTokenDetails"), "cacheReadTokens"),
        cacheWrite: field(field(usage, "inputTokenDetails"), "cacheWriteTokens"),
        outputTotal: output,
        text: field(field(usage, "outputTokenDetails"), "textTokens"),
        reasoning: field(field(usage, "outputTokenDetails"), "reasoningTokens"),
      };
  const inputCacheRead = count(raw.cacheRead) ?? 0;
  const inputCacheWrite = count(raw.cacheWrite) ?? 0;
  const outputReasoning = count(raw.reasoning) ?? 0;
  return {
    inputUncached: count(raw.noCache) ?? Math.max(0, (count(raw.inputTotal) ?? 0) - inputCacheRead - inputCacheWrite),
    inputCacheRead,
    inputCacheWrite,
    outputText: count(raw.text) ?? Math.max(0, (count(raw.outputTotal) ?? 0) - outputReasoning),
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
  const usageMissing = record.usage === undefined || record.usage === null;
  const tokens = usageMissing ? NO_TOKENS : tokenSplit(record.usage);
  return {
    role: roleOf(record),
    attempt: record.attempt,
    step: record.step,
    modelId: record.modelId,
    ...tokens,
    usageMissing,
    rawUsage: usageMissing ? null : record.usage,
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

/** Throws `UnknownModelError` when the price table has no price for the model. */
export function assertModelPriced(prices: PriceTable, modelId: string): void {
  if (!Object.hasOwn(prices.models, modelId)) throw new UnknownModelError(modelId);
}
