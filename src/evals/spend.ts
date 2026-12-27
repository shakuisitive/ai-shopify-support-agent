/**
 * Eval spend: the projected cost of a run before its first model call, and the gitignored ledger
 * of what every non-replay run cost. Only the eval runner writes the ledger.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { costMicros, usdToMicros, type PriceTable, type TokenUsage } from "../config/prices";
import { readTextIfExists } from "./read-text";

/** The spend ledger, relative to the repo root. */
export const SPEND_LEDGER_FILE = ".spend/ledger.jsonl";

/**
 * The mean usage of one agent Run in the first recorded demo of the agent on gpt-6-luna (21,114 input and 1,471 output tokens
 * over 9 Runs, none cached), rounded up. The estimate when no recorded Run is there to average.
 */
export const DEMO_RUN_USAGE: TokenUsage = { inputTokens: 2346, cachedInputTokens: 0, outputTokens: 164 };

export const NO_USAGE: TokenUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
});

/** The token counts of a provider's usage report; a count the provider left out is 0. */
export function tokenUsageOf(usage: {
  inputTokens: { total: number | undefined; cacheRead: number | undefined };
  outputTokens: { total: number | undefined };
}): TokenUsage {
  return {
    inputTokens: usage.inputTokens.total ?? 0,
    cachedInputTokens: usage.inputTokens.cacheRead ?? 0,
    outputTokens: usage.outputTokens.total ?? 0,
  };
}

export interface RunUsageEstimate {
  /** `cache` when averaged over recorded Runs, `demo` for the demo fallback. */
  source: "cache" | "demo";
  /** How many recorded Runs the mean is over. */
  runs: number;
  usage: TokenUsage;
}

/** The usage one agent Run is expected to need: the mean of the recorded Runs, rounded up. */
export function estimateRunUsage(recorded: readonly TokenUsage[]): RunUsageEstimate {
  if (recorded.length === 0) return { source: "demo", runs: 0, usage: DEMO_RUN_USAGE };
  const total = recorded.reduce(addUsage, NO_USAGE);
  const mean = (n: number) => Math.ceil(n / recorded.length);
  return {
    source: "cache",
    runs: recorded.length,
    usage: { inputTokens: mean(total.inputTokens), cachedInputTokens: mean(total.cachedInputTokens), outputTokens: mean(total.outputTokens) },
  };
}

/** The cost of the Runs the cache can't answer, each at the per-Run estimate, in micro-dollars. */
export function projectCostMicros({
  prices,
  modelId,
  uncachedRuns,
  perRun,
}: {
  prices: PriceTable;
  modelId: string;
  uncachedRuns: number;
  perRun: TokenUsage;
}): number {
  return costMicros(prices, modelId, {
    inputTokens: perRun.inputTokens * uncachedRuns,
    cachedInputTokens: perRun.cachedInputTokens * uncachedRuns,
    outputTokens: perRun.outputTokens * uncachedRuns,
  });
}

/** What a run that can call the model is expected to cost, worked out before its first model call. */
export interface SpendProjection {
  /** Runs the cache can't fully answer; in fresh mode, every Run. */
  uncachedRuns: number;
  estimate: RunUsageEstimate;
  projectedMicros: number;
  /** The eval ledger total before this run. */
  evalSpentMicros: number;
  /** The app's model spend read from its database before this run, or why it was not counted. */
  appSpend: AppSpend;
  /** Total spent before this run: the eval ledger plus the app spend when it was counted. */
  spentSoFarMicros: number;
}

/**
 * The app's model spend as the eval runner sees it. Eval spend stays in the ledger file; the app's
 * is read from its database, and is left out when there is no database setting or it can't be read.
 */
export type AppSpend = { counted: true; micros: number } | { counted: false; reason: "no-database-url" | "unreachable" };

export const APP_SPEND_NOT_SET: AppSpend = { counted: false, reason: "no-database-url" };

/** Whether a run with this projection would take the total spent past the cap; never without a cap. */
export const overCap = (p: SpendProjection, capMicros: number | undefined): capMicros is number =>
  capMicros !== undefined && p.spentSoFarMicros + p.projectedMicros > capMicros;

/** `MODEL_SPEND_CAP_USD` in micro-dollars; unset means no cap. */
export const capMicrosOf = (usd: number | undefined): number | undefined => (usd === undefined ? undefined : usdToMicros(usd));

const count = z.number().int().nonnegative();

const spendEntrySchema = z.strictObject({
  at: z.iso.datetime(),
  cacheMode: z.enum(["live", "fresh"]),
  modelId: z.string().min(1),
  priceTableVersion: z.string().min(1),
  cases: count,
  /** The eval cases the run covered. Absent from entries written before runs named them. */
  caseIds: z.array(z.string().min(1)).optional(),
  /** Calls answered by the model, not the cache. */
  modelCalls: count,
  /** Usage of the calls answered by the model. */
  usage: z.strictObject({ inputTokens: count, cachedInputTokens: count, outputTokens: count }),
  costMicros: count,
  /** The run went past the cap with `--force`. */
  forced: z.boolean(),
});

export type SpendEntry = z.infer<typeof spendEntrySchema>;

/** Every entry in the ledger, oldest first; none before the first run. A line it cannot read throws rather than undercount. */
function readSpendEntries(file: string): SpendEntry[] {
  const text = readTextIfExists(file);
  if (text === null) return [];
  return text.split("\n").flatMap((line, i) => {
    if (line.trim() === "") return [];
    try {
      return [spendEntrySchema.parse(JSON.parse(line))];
    } catch (error) {
      throw new Error(`${file} line ${i + 1} is not a spend entry: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  });
}

/** Every run's cost so far, in micro-dollars; 0 before the first run. */
export function readSpendTotalMicros(file: string): number {
  return readSpendEntries(file).reduce((total, e) => total + e.costMicros, 0);
}

/** A run that asked the model again for answers the cache may already have held. */
export interface HandRerun {
  at: string;
  /** Null for an entry written before runs named their cases. */
  caseIds: string[] | null;
  costMicros: number;
}

/** The fresh runs in the ledger after `since`, or all of them when it is null; oldest first. */
export function readHandReruns(file: string, since: string | null): HandRerun[] {
  const after = since === null ? -Infinity : Date.parse(since);
  return readSpendEntries(file)
    .filter((e) => e.cacheMode === "fresh" && Date.parse(e.at) > after)
    .map((e) => ({ at: e.at, caseIds: e.caseIds ?? null, costMicros: e.costMicros }));
}

export function appendSpend(file: string, entry: SpendEntry): void {
  const line = JSON.stringify(spendEntrySchema.parse(entry));
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${line}\n`);
}

export class SpendCapError extends Error {
  constructor(
    readonly spentMicros: number,
    readonly projectedMicros: number,
    readonly capMicros: number,
  ) {
    super(
      `Refused: ${usd(spentMicros)} spent so far + ${usd(projectedMicros)} projected is over the ${usd(capMicros)} cap ` +
        "(MODEL_SPEND_CAP_USD). Raise the cap or pass --force to run anyway.",
    );
    this.name = "SpendCapError";
  }
}

/** Micro-dollars as USD to the hundredth of a cent. */
export const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;
