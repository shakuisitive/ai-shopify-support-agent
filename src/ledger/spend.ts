import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, modelCalls, runs, tickets, WITHDRAWN_STATES } from "../db/schema";
import { inTimeRange, type TimeRange } from "../db/time-range";
import { summed } from "./runs";

/**
 * A half-open time range by model-call time: `from` inclusive, `to` exclusive; either end may be
 * left open. A model call's time is its Run's start, so a Run that starts just before midnight
 * counts on the day it started.
 */
export type SpendRange = TimeRange;

/**
 * Optionally narrows a spend read to a cohort: the model calls of Runs on Tickets created in the
 * range, whenever the calls were made. Without one, every Ticket's calls count.
 */
export interface CohortFilter {
  cohort?: TimeRange;
}

const inRange = (range: SpendRange): SQL | undefined => inTimeRange(modelCalls.at, range);

/** The model calls that match both the model-call-time range and the cohort, when one is given. */
function callsIn(db: Db, input: SpendRange & CohortFilter): SQL | undefined {
  if (input.cohort === undefined) return inRange(input);
  const cohortRuns = db
    .select({ runId: runs.id })
    .from(runs)
    .innerJoin(tickets, eq(tickets.id, runs.ticketId))
    .where(inTimeRange(tickets.createdAt, input.cohort));
  return and(inRange(input), inArray(modelCalls.runId, cohortRuns));
}

/** The cost of the model calls that match `where`. */
async function costOfCalls(db: Db, where: SQL | undefined): Promise<number> {
  const [row] = await db
    .select({ costMicros: summed(modelCalls.costMicros) })
    .from(modelCalls)
    .where(where);
  return row?.costMicros ?? 0;
}

/**
 * The app's model spend in whole micro-dollars: the cost of every model call in the range, whatever
 * became of its Run (failed, Escalated, a store outage, an error, superseded or stale).
 */
export async function appSpendMicros(input: { db: Db } & SpendRange): Promise<number> {
  return costOfCalls(input.db, inRange(input));
}

/**
 * The spend of withdrawn Runs in the range, by model-call time: Runs that made at least one Action
 * and whose Actions all ended `superseded` or `stale`, as Resolution defines them. Read from the
 * Actions' current state, so the answer stands whichever Tickets the Runs belong to and
 * whatever order their audit entries share a millisecond in. With a cohort, only the Runs on
 * Tickets created in it count.
 */
export async function withdrawnRunSpendMicros(input: { db: Db } & SpendRange & CohortFilter): Promise<number> {
  const withdrawnRuns = input.db
    .select({ runId: actions.runId })
    .from(actions)
    .groupBy(actions.runId)
    .having(sql`bool_and(${inArray(actions.state, [...WITHDRAWN_STATES])})`);
  return costOfCalls(input.db, and(inArray(modelCalls.runId, withdrawnRuns), callsIn(input.db, input)));
}

/**
 * The share of input tokens in the range that were read from the prompt cache: cache reads over
 * all input (uncached, cache reads and cache writes), from 0 to 1. Zero when the range has no input,
 * so the dashboard always has a number to show. With a cohort, only the Runs on Tickets created
 * in it count.
 */
export async function cachedInputShare(input: { db: Db } & SpendRange & CohortFilter): Promise<number> {
  const [row] = await input.db
    .select({
      cacheRead: summed(modelCalls.inputCacheRead),
      uncached: summed(modelCalls.inputUncached),
      cacheWrite: summed(modelCalls.inputCacheWrite),
    })
    .from(modelCalls)
    .where(callsIn(input.db, input));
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
