/**
 * Runs eval cases through the real `runAgent` on each case's fake store, with every model call going
 * through the model cache. It builds no provider and reads no env: the caller passes the model, so a
 * replay run with a stand-in model needs no key and makes no network call. Every run that can call
 * the model is metered: projected and checked against the spend cap before its first model call, and
 * appended to the spend ledger after. Laminar, when a key is passed, gets the finished run; a replay
 * never loads it.
 */
import { parseArgs } from "node:util";
import type { MonotonicMs } from "../agent/model-calls";
import { runAgent } from "../agent/run-agent";
import type { AgentResult } from "../agent/result";
import { costMicros, type PriceTable, type TokenUsage } from "../config/prices";
import type { EvalCase } from "./eval-case";
import { buildEvalFixture } from "./fixture";
import { judgeInputFor, judgeReply, type JudgeOutcome } from "./judge";
import { JUDGE_SAMPLES, needsRejudge } from "./judge-gate";
import { sendToLaminar, type LaminarOutcome, type LaminarSettings } from "./laminar";
import { CacheMissError, cachedModel, type CacheableModel, type CacheMode } from "./model-cache";
import { FULL_SET_GATE } from "./scoring";
import {
  addUsage,
  APP_SPEND_NOT_SET,
  appendSpend,
  estimateRunUsage,
  NO_USAGE,
  projectCostMicros,
  readSpendTotalMicros,
  overCap,
  SpendCapError,
  tokenUsageOf,
  type AppSpend,
  type SpendProjection,
} from "./spend";

/** The committed folder of recorded model answers, relative to the repo root. */
export const EVAL_CACHE_DIR = "evals/cache";

/**
 * The provider name OpenAI Responses models report, which is part of every cache key. A replay-only
 * model must use it so its keys match answers a live run recorded.
 */
export const AGENT_PROVIDER = "openai.responses";

export interface EvalRunInput {
  cases: readonly EvalCase[];
  /**
   * The judge scores the replies of `judge` cases that would be sent. Without it nothing is judged.
   * It must have the agent's provider and model id, so its answers are priced and cached alike.
   */
  models: { agent: CacheableModel; judge?: CacheableModel };
  cacheMode: CacheMode;
  cacheDir: string;
  prices: PriceTable;
  /** Required unless replaying; a replay ignores it. */
  spend?: SpendSettings;
  /** Times each model call; `performance.now` when unset. */
  monotonicMs?: MonotonicMs;
  /** Traces and scores go to Laminar only when its key is set and the run is not a replay. */
  laminar?: LaminarSettings;
}

export interface SpendSettings {
  ledgerFile: string;
  /** Unset means no cap. */
  capMicros?: number;
  /** Run even when the projection would take the total spent past the cap. */
  force: boolean;
  /** Told the projection before the cap check and the first model call. */
  onProjected?: (projection: SpendProjection) => void;
  now?: () => Date;
  /**
   * The app's model spend so far, added to the eval ledger total for the projection, the cap check
   * and the running total. Unset means app spend is not counted. Never called in a replay.
   */
  appSpend?: () => Promise<AppSpend>;
}

export interface SpendReport {
  projection: SpendProjection;
  capMicros?: number;
  forced: boolean;
  /** What this run's model answers cost. */
  spentMicros: number;
  /** Total spent after this run: the eval ledger, plus the app spend when it was counted. */
  totalMicros: number;
}

export type EvalCaseRun =
  | { kind: "completed"; result: AgentResult }
  /** A replay found no recorded answer for this call, so the case could not run. */
  | { kind: "cache_miss"; key: string }
  /** `runAgent` threw (a network or auth error in a live run, or a bug). */
  | { kind: "failed"; error: string };

export interface EvalCaseReport {
  caseId: string;
  run: EvalCaseRun;
  /** Null when the case was not judged: no judge, not a `judge` case, or no reply that would be sent. */
  judge: JudgeOutcome | null;
  /** The cache key of every model call the case made, in order. */
  cacheKeys: string[];
  /** Calls answered from the cache. */
  cacheHits: number;
  /** Calls that reached the model. */
  modelCalls: number;
  /** Usage of the calls the cache answered, as recorded, and of those the model answered. */
  usage: { cache: TokenUsage; model: TokenUsage };
  /** What every answered agent call cost, cached or not: the cost of this Run had nothing been cached. */
  costMicros: number;
  /** What the judge's call cost, cached or not; 0 when nothing was judged. Not part of the Run's cost. */
  judgeCostMicros: number;
}

export interface EvalReport {
  cacheMode: CacheMode;
  provider: string;
  modelId: string;
  cases: EvalCaseReport[];
  /** The cost of every answered call, cached or not. */
  recordedCostMicros: number;
  /** Null for a replay, which spends nothing and adds nothing to the ledger. */
  spend: SpendReport | null;
  /** Whether the run went to Laminar. Nothing else in the report depends on it. */
  laminar: LaminarOutcome;
}

/**
 * Runs the cases one after another; a case that fails is reported and the rest still run. A run
 * that can call the model is refused when the total spent plus its projection is over the cap,
 * unless forced.
 */
export async function runEvals(input: EvalRunInput): Promise<EvalReport> {
  const { cacheMode, prices, spend } = input;
  const { provider, modelId } = input.models.agent;
  const { judge } = input.models;
  if (judge !== undefined && (judge.provider !== provider || judge.modelId !== modelId)) {
    throw new Error(`The judge must be ${provider}/${modelId} like the agent, not ${judge.provider}/${judge.modelId}`);
  }

  let metered: { mode: "live" | "fresh"; spend: SpendSettings } | undefined;
  if (cacheMode !== "replay") {
    if (spend === undefined) throw new Error("A run that can call the model must be metered: pass the spend ledger");
    metered = { mode: cacheMode, spend };
  }
  let projection: SpendProjection | undefined;
  if (metered !== undefined) {
    const evalSpentMicros = readSpendTotalMicros(metered.spend.ledgerFile);
    const appSpend = (await metered.spend.appSpend?.()) ?? APP_SPEND_NOT_SET;
    projection = await project(input, evalSpentMicros, appSpend);
    metered.spend.onProjected?.(projection);
    if (overCap(projection, metered.spend.capMicros) && !metered.spend.force) {
      throw new SpendCapError(projection.spentSoFarMicros, projection.projectedMicros, metered.spend.capMicros);
    }
  }

  const cases: EvalCaseReport[] = [];
  for (const c of input.cases) cases.push(await runCase(c, input, cacheMode));
  const recordedCostMicros = costMicros(prices, modelId, cases.map((r) => addUsage(r.usage.cache, r.usage.model)).reduce(addUsage, NO_USAGE));
  const report = { cacheMode, provider, modelId, cases, recordedCostMicros };
  const sendLaminar = () => sendToLaminar({ settings: input.laminar, cacheMode, modelId, cases: input.cases, reports: cases });
  if (metered === undefined || projection === undefined) return { ...report, spend: null, laminar: await sendLaminar() };

  const usage = cases.map((r) => r.usage.model).reduce(addUsage, NO_USAGE);
  const spentMicros = costMicros(prices, modelId, usage);
  const forced = overCap(projection, metered.spend.capMicros);
  appendSpend(metered.spend.ledgerFile, {
    at: (metered.spend.now?.() ?? new Date()).toISOString(),
    cacheMode: metered.mode,
    modelId,
    priceTableVersion: prices.version,
    cases: cases.length,
    caseIds: cases.map((r) => r.caseId),
    modelCalls: cases.reduce((n, r) => n + r.modelCalls, 0),
    usage,
    costMicros: spentMicros,
    forced,
  });
  return {
    ...report,
    spend: {
      projection,
      ...(metered.spend.capMicros === undefined ? {} : { capMicros: metered.spend.capMicros }),
      forced,
      spentMicros,
      totalMicros: projection.spentSoFarMicros + spentMicros,
    },
    laminar: await sendLaminar(),
  };
}

/**
 * Replays the cases first, which needs no model, to find the Runs the cache can't fully answer. In
 * fresh mode every Run calls the model. Each is priced at the mean usage of the Runs that replayed.
 */
async function project(input: EvalRunInput, evalSpentMicros: number, appSpend: AppSpend): Promise<SpendProjection> {
  const { provider, modelId } = input.models.agent;
  const replayModel = replayOnlyModel({ provider, modelId });
  const replayInput = { ...input, models: { agent: replayModel, ...(input.models.judge === undefined ? {} : { judge: replayModel }) } };
  const replayed: EvalCaseReport[] = [];
  for (const c of input.cases) replayed.push(await runCase(c, replayInput, "replay"));
  // A Run whose reply the cache has but whose judge answer it lacks still calls the model.
  const recorded = replayed.filter((r) => r.run.kind === "completed" && r.judge?.kind !== "cache_miss").map((r) => r.usage.cache);
  const uncachedRuns = input.cacheMode === "fresh" ? input.cases.length : input.cases.length - recorded.length;
  const estimate = estimateRunUsage(recorded);
  return {
    uncachedRuns,
    estimate,
    projectedMicros: projectCostMicros({ prices: input.prices, modelId, uncachedRuns, perRun: estimate.usage }),
    evalSpentMicros,
    appSpend,
    spentSoFarMicros: evalSpentMicros + (appSpend.counted ? appSpend.micros : 0),
  };
}

async function runCase(c: EvalCase, input: EvalRunInput, mode: CacheMode): Promise<EvalCaseReport> {
  const { store, ticket, now, timeZone } = buildEvalFixture(c);
  const calls = { cacheKeys: [] as string[], cacheHits: 0, modelCalls: 0 };
  const usage = { cache: NO_USAGE, model: NO_USAGE };
  // Every answered call's usage, cached or not, kept apart for the Run and the judge so each is priced on its own.
  const answered = { run: NO_USAGE, judge: NO_USAGE };
  const throughCache = (inner: CacheableModel, role: keyof typeof answered, sample = 1) =>
    cachedModel({
      model: inner,
      dir: input.cacheDir,
      mode,
      sample,
      onCall: ({ key, answeredBy, usage: callUsage }) => {
        calls.cacheKeys.push(key);
        if (answeredBy === "cache") calls.cacheHits += 1;
        else calls.modelCalls += 1;
        usage[answeredBy] = addUsage(usage[answeredBy], tokenUsageOf(callUsage));
        answered[role] = addUsage(answered[role], tokenUsageOf(callUsage));
      },
    });
  const model = throughCache(input.models.agent, "run");
  let actionCount = 0;

  let run: EvalCaseRun;
  try {
    const result = await runAgent(ticket, {
      store,
      model,
      now,
      timeZone,
      newActionId: () => `action-${(actionCount += 1)}`,
      draftOnEscalate: false,
      monotonicMs: input.monotonicMs ?? (() => performance.now()),
    });
    run = { kind: "completed", result };
  } catch (error) {
    run = failureOf(error, calls.cacheKeys);
  }

  let judge: JudgeOutcome | null = null;
  const reply = run.kind === "completed" && run.result.route !== "escalate" ? run.result.draft?.reply : undefined;
  if (input.models.judge !== undefined && c.tags.includes("judge") && reply !== undefined && run.kind === "completed") {
    try {
      const judgeInput = await judgeInputFor(c, reply, { actions: run.result.actions, snapshot: run.result.snapshot });
      const first = await judgeReply(judgeInput, throughCache(input.models.judge, "judge"));
      if (needsRejudge(first.overall, FULL_SET_GATE.minJudgeScore)) {
        // The same reply text again, each sample recorded under its own key; the gate takes the median.
        try {
          const rejudges = [];
          for (let sample = 2; sample <= JUDGE_SAMPLES; sample++) rejudges.push(await judgeReply(judgeInput, throughCache(input.models.judge, "judge", sample)));
          judge = { kind: "scored", score: first, rejudges };
        } catch (error) {
          // The first score stands; the failed re-judge is reported beside it.
          judge = { kind: "scored", score: first, rejudgeFailure: failureOf(error, calls.cacheKeys) };
        }
      } else {
        judge = { kind: "scored", score: first };
      }
    } catch (error) {
      judge = failureOf(error, calls.cacheKeys);
    }
  }
  const price = (u: TokenUsage) => costMicros(input.prices, input.models.agent.modelId, u);
  return { caseId: c.id, run, judge, ...calls, usage, costMicros: price(answered.run), judgeCostMicros: price(answered.judge) };
}

/**
 * A thrown Run or judge call as a cache miss or a failure. A miss's key is added to the case's keys,
 * so the entry it needs is known.
 */
function failureOf(error: unknown, keys: string[]): { kind: "cache_miss"; key: string } | { kind: "failed"; error: string } {
  const miss = findCacheMiss(error);
  if (miss === undefined) return { kind: "failed", error: error instanceof Error ? error.message : String(error) };
  keys.push(miss.key);
  return { kind: "cache_miss", key: miss.key };
}

/**
 * Every cache key the run's cases asked for, or null when a case or judge call stopped part way:
 * it never asked for its later answers, so which entries are unused is not known.
 */
export function cacheKeysInUse(report: EvalReport): string[] | null {
  const unfinished = report.cases.some((r) => r.run.kind !== "completed" || r.judge?.kind === "failed" || r.judge?.kind === "cache_miss");
  return unfinished ? null : report.cases.flatMap((r) => r.cacheKeys);
}

/** How many wrappers deep to look; the SDK wraps an error once or twice at most. */
const MAX_WRAP_DEPTH = 5;

/**
 * The cache miss behind an error. The SDK can wrap what a model throws: in `cause`, in a retry
 * error's `lastError` and `errors`. Classify and Draft rethrow anything that isn't a bad output, so a
 * miss always reaches here rather than becoming a failed Run.
 */
function findCacheMiss(error: unknown, depth = 0): CacheMissError | undefined {
  if (error instanceof CacheMissError) return error;
  if (depth > MAX_WRAP_DEPTH || typeof error !== "object" || error === null) return undefined;
  const { cause, lastError, errors } = error as { cause?: unknown; lastError?: unknown; errors?: unknown };
  for (const inner of [cause, lastError, ...(Array.isArray(errors) ? errors : [])]) {
    const miss = findCacheMiss(inner, depth + 1);
    if (miss) return miss;
  }
  return undefined;
}

/**
 * A model for replay runs: it has the provider and model id the answers were recorded under, so the
 * cache keys match, and it refuses to be called, so a replay can never reach a provider.
 */
export function replayOnlyModel({ provider, modelId }: { provider: string; modelId: string }): CacheableModel {
  const refuse = async (): Promise<never> => {
    throw new Error(`${provider}/${modelId} is a replay-only model; it answers from the cache and is never called`);
  };
  return { specificationVersion: "v4", provider, modelId, supportedUrls: {}, doGenerate: refuse, doStream: refuse };
}

/** Every case, or only the one with `caseId`. An id no case has is refused. */
export function selectCases(cases: readonly EvalCase[], caseId?: string): EvalCase[] {
  if (caseId === undefined) return [...cases];
  const found = cases.filter((c) => c.id === caseId);
  if (found.length === 0) throw new Error(`No eval case has the id ${caseId}`);
  return found;
}

export interface EvalArgs {
  /** Run only this case. */
  caseId?: string;
  /** Call the model even when an answer is cached, and record the new answer. */
  fresh: boolean;
  /** Run even when the projected cost would take the total spent past the cap. */
  force: boolean;
}

/** Reads `--case <id>`, `--fresh` and `--force` from the command line; any other argument is refused. */
export function parseEvalArgs(argv: readonly string[]): EvalArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: { case: { type: "string" }, fresh: { type: "boolean", default: false }, force: { type: "boolean", default: false } },
    strict: true,
    allowPositionals: false,
  });
  return { ...(values.case === undefined ? {} : { caseId: values.case }), fresh: values.fresh, force: values.force };
}
