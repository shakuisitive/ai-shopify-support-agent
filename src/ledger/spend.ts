import { and, asc, gte, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Db } from "../db/db";
import { auditEntries, modelCalls } from "../db/schema";
import { withdrawnRunIds, type WithdrawalEntry } from "./resolution";

/**
 * A half-open time range by model-call time: `from` inclusive, `to` exclusive; either end may be
 * left open. A model call's time is its Run's start, so a Run that starts just before midnight
 * counts on the day it started.
 */
export interface SpendRange {
  from?: Date;
  to?: Date;
}

function inRange(range: SpendRange): SQL | undefined {
  return and(
    range.from === undefined ? undefined : gte(modelCalls.at, range.from),
    range.to === undefined ? undefined : lt(modelCalls.at, range.to),
  );
}

const summed = (column: AnyPgColumn) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);

/**
 * The app's model spend in whole micro-dollars: the cost of every model call in the range, whatever
 * became of its Run (failed, Escalated, a store outage, an error, superseded or stale).
 */
export async function appSpendMicros(input: { db: Db } & SpendRange): Promise<number> {
  const [row] = await input.db
    .select({ costMicros: summed(modelCalls.costMicros) })
    .from(modelCalls)
    .where(inRange(input));
  return row?.costMicros ?? 0;
}

/**
 * The spend of withdrawn Runs in the range, by model-call time: Runs whose Actions all ended
 * `superseded` or `stale`, as Resolution defines them. Read from every audit entry about an Action,
 * so the answer stands whichever Tickets the Runs belong to.
 */
export async function withdrawnRunSpendMicros(input: { db: Db } & SpendRange): Promise<number> {
  const entries = await input.db
    .select({
      kind: auditEntries.kind,
      runId: auditEntries.runId,
      actionId: auditEntries.actionId,
      toState: auditEntries.toState,
    })
    .from(auditEntries)
    .where(isNotNull(auditEntries.actionId))
    .orderBy(asc(auditEntries.at), asc(auditEntries.id));
  const withdrawn = withdrawnRunIds(
    entries.map((e) => ({
      ...e,
      toState: e.toState as WithdrawalEntry["toState"],
    })),
  );
  if (withdrawn.size === 0) return 0;
  const [row] = await input.db
    .select({ costMicros: summed(modelCalls.costMicros) })
    .from(modelCalls)
    .where(and(inArray(modelCalls.runId, [...withdrawn]), inRange(input)));
  return row?.costMicros ?? 0;
}

/**
 * The share of input tokens in the range that were read from the prompt cache: cache reads over
 * all input (uncached, cache reads and cache writes), from 0 to 1. Zero when the range has no input,
 * so the dashboard always has a number to show.
 */
export async function cachedInputShare(input: { db: Db } & SpendRange): Promise<number> {
  const [row] = await input.db
    .select({
      cacheRead: summed(modelCalls.inputCacheRead),
      uncached: summed(modelCalls.inputUncached),
      cacheWrite: summed(modelCalls.inputCacheWrite),
    })
    .from(modelCalls)
    .where(inRange(input));
  if (!row) return 0;
  const total = row.cacheRead + row.uncached + row.cacheWrite;
  return total === 0 ? 0 : row.cacheRead / total;
}

export interface SpendCapStatus {
  /** Every model call's cost, all time. */
  spentMicros: number;
  /** `MODEL_SPEND_CAP_USD` in micro-dollars; null when unset, which means no cap. */
  capMicros: number | null;
  /** Whether the worker may still call the model: false only when spend is strictly past a set cap. */
  allowed: boolean;
}

/** How much the app has spent on the model, all time, against the optional cap. */
export async function spendCapStatus(input: { db: Db; capMicros: number | null }): Promise<SpendCapStatus> {
  const spentMicros = await appSpendMicros({ db: input.db });
  return {
    spentMicros,
    capMicros: input.capMicros,
    allowed: input.capMicros === null || spentMicros <= input.capMicros,
  };
}
