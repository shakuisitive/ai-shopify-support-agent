import { asc, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  extractedSchema,
  INTENTS,
  MODEL_FLAGS,
  REASON_CODES,
  ROUTES,
  type AgentResult,
  type DraftToolResult,
  type Extracted,
  type Intent,
  type ModelFlag,
  type ReasonCode,
  type Route,
} from "../agent/result";
import type { PriceTable } from "../config/prices";
import type { Db } from "../db/db";
import {
  MODEL_CALL_ROLES,
  modelCalls,
  RUN_OUTCOMES,
  runs,
  SNAPSHOT_OUTCOMES,
  tickets,
  type ModelCallRole,
  type RunOutcome,
} from "../db/schema";
import { inTimeRange, type TimeRange } from "../db/time-range";
import { looksLikeUuid } from "../inbox/ticket-id";
import { snapshotSchema, type Snapshot } from "../store/snapshot";
import { modelCallRow, type TokenSplit } from "./model-call-row";
import { traceLikelyExpired } from "./trace-retention";

export { RUN_OUTCOMES, type RunOutcome };

/** A Run whose agent call threw: nothing came back but whether the worker should try again. */
export interface ErrorRunResult {
  outcome: "error";
  retryable: boolean;
}

/** Where a Run's trace lives. The link is null when no project is set to build it from. */
export interface RunTrace {
  traceId: string;
  traceUrl: string | null;
}

/** One model call of a recorded Run, as read back. */
export interface StoredModelCall {
  /** The call's place within its Run, from 1. */
  seq: number;
  role: ModelCallRole;
  attempt: number;
  step: number | null;
  modelId: string;
  inputUncached: number;
  inputCacheRead: number;
  inputCacheWrite: number;
  outputText: number;
  outputReasoning: number;
  usageMissing: boolean;
  rawUsage: unknown;
  latencyMs: number | null;
  costMicros: number;
  priceTableVersion: string;
  /** The Run's start instant. */
  at: Date;
}

/** A recorded Run with its evidence and model calls. */
export interface StoredRun {
  id: string;
  ticketId: string;
  attempt: number;
  rerunOfRunId: string | null;
  startedAt: Date;
  finishedAt: Date;
  outcome: RunOutcome;
  retryable: boolean;
  intents: Intent[];
  confidence: number | null;
  extracted: Extracted | null;
  flags: ModelFlag[];
  /** Null only for an `error` Run. */
  route: Route | null;
  /** In the order routing produced them. */
  reasonCodes: ReasonCode[];
  snapshot: Snapshot | null;
  reply: string | null;
  citedSectionIds: string[];
  rationale: string | null;
  /** The Draft's tool calls in call order, each with what it returned. */
  toolCalls: DraftToolResult[];
  /** Whole micro-dollars: the sum of its model calls. */
  costMicros: number;
  trace: RunTrace | null;
  modelCalls: StoredModelCall[];
}

const intentsSchema = z.array(z.enum(INTENTS));
const flagsSchema = z.array(z.enum(MODEL_FLAGS));
const reasonCodesSchema = z.array(z.enum(REASON_CODES));
const routeSchema = z.enum(ROUTES);
const toolCallsSchema = z.array(z.object({ toolName: z.string(), input: z.unknown(), output: z.unknown() }));

const keepsSnapshot = (outcome: RunOutcome) => (SNAPSHOT_OUTCOMES as readonly RunOutcome[]).includes(outcome);

/** The Run row's decision fields. An `error` Run has none of them. */
function decisionFields(result: AgentResult | ErrorRunResult) {
  if (result.outcome === "error") {
    return {
      intents: [],
      confidence: null,
      extracted: null,
      flags: [],
      route: null,
      reasonCodes: [],
      snapshot: null,
      reply: null,
      rationale: null,
      citedSectionIds: [],
      toolCalls: [],
    };
  }
  return {
    intents: intentsSchema.parse(result.intents),
    confidence: result.confidence,
    extracted: result.extracted === null ? null : extractedSchema.parse(result.extracted),
    flags: flagsSchema.parse(result.flags),
    route: routeSchema.parse(result.route),
    reasonCodes: reasonCodesSchema.parse(result.reasonCodes),
    // A Run that never checked its order keeps no Snapshot, so another customer's order is never kept.
    snapshot: keepsSnapshot(result.outcome) && result.snapshot !== null ? snapshotSchema.parse(result.snapshot) : null,
    reply: result.draft?.reply ?? null,
    rationale: result.draft?.rationale ?? null,
    citedSectionIds: result.draft?.citedSectionIds ?? [],
    toolCalls: toolCallsSchema.parse(result.toolResults),
  };
}

/**
 * Records a finished Run and its priced model calls on the given handle, which may be an open
 * transaction; it opens none of its own, so pass a transaction to make the Run commit or fail with
 * the caller's other writes. The Run id is the caller's UUIDv7. Every model call is priced before
 * anything is written, so an unpriced model id throws and writes nothing. Runs are never updated.
 */
export async function recordRun(input: {
  db: Db;
  runId: string;
  ticketId: string;
  result: AgentResult | ErrorRunResult;
  startedAt: Date;
  finishedAt: Date;
  attempt: number;
  rerunOfRunId?: string;
  trace: RunTrace | null;
  prices: PriceTable;
}): Promise<{ runId: string; costMicros: number }> {
  const { result } = input;
  const calls = result.outcome === "error" ? [] : result.modelCalls.map((c) => modelCallRow(input.prices, c));
  const costMicros = calls.reduce((sum, c) => sum + c.costMicros, 0);

  await input.db.insert(runs).values({
    id: input.runId,
    ticketId: input.ticketId,
    attempt: input.attempt,
    rerunOfRunId: input.rerunOfRunId ?? null,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    outcome: result.outcome,
    retryable: result.retryable,
    ...decisionFields(result),
    costMicros,
    traceId: input.trace?.traceId ?? null,
    traceUrl: input.trace?.traceUrl ?? null,
  });
  if (calls.length > 0) {
    await input.db.insert(modelCalls).values(
      calls.map(({ elapsedMs, ...call }, i) => ({
        ...call,
        runId: input.runId,
        seq: i + 1,
        latencyMs: elapsedMs,
        at: input.startedAt,
      })),
    );
  }
  return { runId: input.runId, costMicros };
}

type RunRow = typeof runs.$inferSelect;

/** A stored Route, checked; null for an `error` Run. */
export const parseRoute = (route: string | null): Route | null => (route === null ? null : routeSchema.parse(route));

const traceOf = (row: Pick<RunRow, "traceId" | "traceUrl">): RunTrace | null =>
  row.traceId === null ? null : { traceId: row.traceId, traceUrl: row.traceUrl };

async function readRun(db: Db, row: RunRow): Promise<StoredRun> {
  const calls = await db.select().from(modelCalls).where(eq(modelCalls.runId, row.id)).orderBy(asc(modelCalls.seq));
  return {
    id: row.id,
    ticketId: row.ticketId,
    attempt: row.attempt,
    rerunOfRunId: row.rerunOfRunId,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    outcome: row.outcome,
    retryable: row.retryable,
    intents: intentsSchema.parse(row.intents),
    confidence: row.confidence,
    extracted: row.extracted === null ? null : extractedSchema.parse(row.extracted),
    flags: flagsSchema.parse(row.flags),
    route: parseRoute(row.route),
    reasonCodes: reasonCodesSchema.parse(row.reasonCodes),
    snapshot: row.snapshot === null ? null : snapshotSchema.parse(row.snapshot),
    reply: row.reply,
    citedSectionIds: row.citedSectionIds,
    rationale: row.rationale,
    toolCalls: toolCallsSchema.parse(row.toolCalls),
    costMicros: row.costMicros,
    trace: traceOf(row),
    modelCalls: calls.map(({ id: _id, runId: _runId, ...call }) => call),
  };
}

/** A recorded Run with its model calls, tool calls, Snapshot and trace link, or null for an unknown id. */
export async function getRun(input: { db: Db; runId: string }): Promise<StoredRun | null> {
  if (!looksLikeUuid(input.runId)) return null;
  const [row] = await input.db.select().from(runs).where(eq(runs.id, input.runId));
  return row ? readRun(input.db, row) : null;
}

/** The Ticket's newest Run by start time, or null when it has none. */
export async function latestRunForTicket(input: { db: Db; ticketId: string }): Promise<StoredRun | null> {
  if (!looksLikeUuid(input.ticketId)) return null;
  const [row] = await input.db
    .select()
    .from(runs)
    .where(eq(runs.ticketId, input.ticketId))
    .orderBy(desc(runs.startedAt), desc(runs.id))
    .limit(1);
  return row ? readRun(input.db, row) : null;
}

/** Whether the Run's thread was longer than the history cap, so the model did not see all of it. */
export const wasHistoryTruncated = (run: Pick<StoredRun, "reasonCodes">): boolean =>
  run.reasonCodes.includes("history_truncated");

/** What one model-call role cost within a Run. */
export interface RoleCost {
  role: ModelCallRole;
  calls: number;
  tokens: TokenSplit;
  /** Whole micro-dollars. */
  costMicros: number;
}

/** One Run as the Ticket view lists it: its routing, its cost by role and its trace. */
export interface TicketRun {
  id: string;
  attempt: number;
  rerunOfRunId: string | null;
  startedAt: Date;
  finishedAt: Date;
  outcome: RunOutcome;
  /** Null only for an `error` Run. */
  route: Route | null;
  reasonCodes: ReasonCode[];
  /** Only the roles the Run used, in call-role order: Classify, its retry, then Draft steps. */
  roles: RoleCost[];
  tokens: TokenSplit;
  /** Whole micro-dollars. */
  costMicros: number;
  trace: RunTrace | null;
  /** True when the trace link is older than the retention, so it has probably been deleted. */
  traceLikelyExpired: boolean;
}

const noTokens = (): TokenSplit => ({ inputUncached: 0, inputCacheRead: 0, inputCacheWrite: 0, outputText: 0, outputReasoning: 0 });

function addTokens(into: TokenSplit, more: TokenSplit): void {
  into.inputUncached += more.inputUncached;
  into.inputCacheRead += more.inputCacheRead;
  into.inputCacheWrite += more.inputCacheWrite;
  into.outputText += more.outputText;
  into.outputReasoning += more.outputReasoning;
}

/** The sum of a numeric column as a number, 0 over no rows. */
export const summed = (column: AnyPgColumn) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);

/**
 * A Ticket's Runs, oldest first, each with its Route, Reason codes, cost and tokens by role, and
 * trace link, plus the Ticket's total cost. The total is summed from the Runs on every read, never
 * stored. `now` and the trace retention (7 days by default) decide `traceLikelyExpired`.
 */
export async function runsForTicket(input: {
  db: Db;
  ticketId: string;
  now: Date;
  traceRetentionDays?: number;
}): Promise<{ runs: TicketRun[]; totalCostMicros: number }> {
  if (!looksLikeUuid(input.ticketId)) return { runs: [], totalCostMicros: 0 };
  const rows = await input.db
    .select()
    .from(runs)
    .where(eq(runs.ticketId, input.ticketId))
    .orderBy(asc(runs.startedAt), asc(runs.id));
  const byRole = await input.db
    .select({
      runId: modelCalls.runId,
      role: modelCalls.role,
      calls: count(),
      inputUncached: summed(modelCalls.inputUncached),
      inputCacheRead: summed(modelCalls.inputCacheRead),
      inputCacheWrite: summed(modelCalls.inputCacheWrite),
      outputText: summed(modelCalls.outputText),
      outputReasoning: summed(modelCalls.outputReasoning),
      costMicros: summed(modelCalls.costMicros),
    })
    .from(modelCalls)
    .innerJoin(runs, eq(runs.id, modelCalls.runId))
    .where(eq(runs.ticketId, input.ticketId))
    .groupBy(modelCalls.runId, modelCalls.role);

  const ticketRuns = rows.map((row): TicketRun => {
    const roles = byRole
      .filter((r) => r.runId === row.id)
      .sort((a, b) => MODEL_CALL_ROLES.indexOf(a.role) - MODEL_CALL_ROLES.indexOf(b.role))
      .map(({ runId: _runId, role, calls, costMicros, ...tokens }) => ({ role, calls, tokens, costMicros }));
    const tokens = noTokens();
    for (const r of roles) addTokens(tokens, r.tokens);
    const trace = traceOf(row);
    return {
      id: row.id,
      attempt: row.attempt,
      rerunOfRunId: row.rerunOfRunId,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      outcome: row.outcome,
      route: parseRoute(row.route),
      reasonCodes: reasonCodesSchema.parse(row.reasonCodes),
      roles,
      tokens,
      costMicros: row.costMicros,
      trace,
      // A Run with no link has nothing to go dead.
      traceLikelyExpired:
        trace?.traceUrl != null &&
        traceLikelyExpired({ startedAt: row.startedAt, now: input.now, retentionDays: input.traceRetentionDays }),
    };
  });
  return { runs: ticketRuns, totalCostMicros: ticketRuns.reduce((sum, r) => sum + r.costMicros, 0) };
}

/** A Ticket's latest Run, as the Ticket list shows it. */
export interface LatestRoute {
  runId: string;
  outcome: RunOutcome;
  /** Null when the latest Run is an `error` Run, which never reached routing. */
  route: Route | null;
  reasonCodes: ReasonCode[];
}

/**
 * The Route and Reason codes of each listed Ticket's newest Run, in one query. A Ticket with no Run
 * (or an id that is not a Ticket id) has no entry.
 */
export async function latestRouteForTickets(input: { db: Db; ticketIds: readonly string[] }): Promise<Map<string, LatestRoute>> {
  const ticketIds = input.ticketIds.filter(looksLikeUuid);
  if (ticketIds.length === 0) return new Map();
  const rows = await input.db
    .selectDistinctOn([runs.ticketId], {
      ticketId: runs.ticketId,
      runId: runs.id,
      outcome: runs.outcome,
      route: runs.route,
      reasonCodes: runs.reasonCodes,
    })
    .from(runs)
    .where(inArray(runs.ticketId, ticketIds))
    .orderBy(runs.ticketId, desc(runs.startedAt), desc(runs.id));
  return new Map(
    rows.map((row) => [
      row.ticketId,
      {
        runId: row.runId,
        outcome: row.outcome,
        route: parseRoute(row.route),
        reasonCodes: reasonCodesSchema.parse(row.reasonCodes),
      },
    ]),
  );
}

/** The total cost in whole micro-dollars of every Run of the given Tickets, summed on each read. */
export async function costForTickets(input: { db: Db; ticketIds: readonly string[] }): Promise<number> {
  const ticketIds = input.ticketIds.filter(looksLikeUuid);
  if (ticketIds.length === 0) return 0;
  const [row] = await input.db
    .select({ costMicros: summed(runs.costMicros) })
    .from(runs)
    .where(inArray(runs.ticketId, ticketIds));
  return row?.costMicros ?? 0;
}

/** What the Tickets created in a range cost, whenever their Runs ran. */
export interface CohortCost {
  /** Whole micro-dollars: the stored cost of every Run, the same sum `costForTickets` gives. */
  costMicros: number;
  /** Every Run, of every outcome. */
  runs: number;
  /** Runs with at least one model call; an error Run or a budget-exhausted one has none. */
  runsWithModelCalls: number;
  /** Input tokens of every model call, by how the provider billed them. */
  inputTokens: { cacheRead: number; uncached: number; cacheWrite: number };
}

/**
 * The cost of the Tickets created in the range, in one query: each of their Runs joined to its
 * model calls' totals, so a Run with no calls still counts as a Run.
 */
export async function costForTicketsCreatedIn(input: { db: Db; cohort: TimeRange }): Promise<CohortCost> {
  const perRun = input.db
    .select({
      runId: modelCalls.runId,
      cacheRead: summed(modelCalls.inputCacheRead).as("cache_read"),
      uncached: summed(modelCalls.inputUncached).as("uncached"),
      cacheWrite: summed(modelCalls.inputCacheWrite).as("cache_write"),
    })
    .from(modelCalls)
    .groupBy(modelCalls.runId)
    .as("per_run");
  const total = (column: SQL.Aliased<number>) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);
  const [row] = await input.db
    .select({
      costMicros: summed(runs.costMicros),
      runs: count(),
      runsWithModelCalls: count(perRun.runId),
      cacheRead: total(perRun.cacheRead),
      uncached: total(perRun.uncached),
      cacheWrite: total(perRun.cacheWrite),
    })
    .from(runs)
    .innerJoin(tickets, eq(tickets.id, runs.ticketId))
    .leftJoin(perRun, eq(perRun.runId, runs.id))
    .where(inTimeRange(tickets.createdAt, input.cohort));
  return {
    costMicros: row?.costMicros ?? 0,
    runs: row?.runs ?? 0,
    runsWithModelCalls: row?.runsWithModelCalls ?? 0,
    inputTokens: { cacheRead: row?.cacheRead ?? 0, uncached: row?.uncached ?? 0, cacheWrite: row?.cacheWrite ?? 0 },
  };
}

/** How many Runs, of every outcome, were made on the Tickets created in the range, whenever they ran. */
export async function runCountForTicketsCreatedIn(input: { db: Db; cohort: TimeRange }): Promise<number> {
  const [row] = await input.db
    .select({ n: count() })
    .from(runs)
    .innerJoin(tickets, eq(tickets.id, runs.ticketId))
    .where(inTimeRange(tickets.createdAt, input.cohort));
  return row?.n ?? 0;
}
