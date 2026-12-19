/**
 * Runs eval cases through the real `runAgent` on each case's fake store, with every model call going
 * through the model cache. It builds no provider and reads no env: the caller passes the model, so a
 * replay run with a stand-in model needs no key and makes no network call.
 */
import { parseArgs } from "node:util";
import { runAgent } from "../agent/run-agent";
import type { AgentResult } from "../agent/result";
import type { EvalCase } from "./eval-case";
import { buildEvalFixture } from "./fixture";
import { CacheMissError, cachedModel, type CacheableModel, type CacheMode } from "./model-cache";

/** The committed folder of recorded model answers, relative to the repo root. */
export const EVAL_CACHE_DIR = "evals/cache";

export interface EvalRunInput {
  cases: readonly EvalCase[];
  models: { agent: CacheableModel };
  cacheMode: CacheMode;
  cacheDir: string;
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
  /** The cache key of every model call the case made, in order. */
  cacheKeys: string[];
  /** Calls answered from the cache. */
  cacheHits: number;
  /** Calls that reached the model. */
  modelCalls: number;
}

export interface EvalReport {
  cacheMode: CacheMode;
  provider: string;
  modelId: string;
  cases: EvalCaseReport[];
}

/** Runs the cases one after another; a case that fails is reported and the rest still run. */
export async function runEvals(input: EvalRunInput): Promise<EvalReport> {
  const cases: EvalCaseReport[] = [];
  for (const c of input.cases) cases.push(await runCase(c, input));
  const { provider, modelId } = input.models.agent;
  return { cacheMode: input.cacheMode, provider, modelId, cases };
}

async function runCase(c: EvalCase, input: EvalRunInput): Promise<EvalCaseReport> {
  const { store, ticket, now, timeZone } = buildEvalFixture(c);
  const report: EvalCaseReport = { caseId: c.id, run: { kind: "failed", error: "not run" }, cacheKeys: [], cacheHits: 0, modelCalls: 0 };
  const model = cachedModel({
    model: input.models.agent,
    dir: input.cacheDir,
    mode: input.cacheMode,
    onCall: ({ key, answeredBy }) => {
      report.cacheKeys.push(key);
      if (answeredBy === "cache") report.cacheHits += 1;
      else report.modelCalls += 1;
    },
  });
  let actionCount = 0;

  try {
    const result = await runAgent(ticket, {
      store,
      model,
      now,
      timeZone,
      newActionId: () => `action-${(actionCount += 1)}`,
      draftOnEscalate: false,
    });
    report.run = { kind: "completed", result };
  } catch (error) {
    const miss = findCacheMiss(error);
    if (miss) {
      report.cacheKeys.push(miss.key);
      report.run = { kind: "cache_miss", key: miss.key };
    } else {
      report.run = { kind: "failed", error: error instanceof Error ? error.message : String(error) };
    }
  }
  return report;
}

/** The cache miss behind an error, looking through any errors the SDK wrapped it in. */
function findCacheMiss(error: unknown, depth = 0): CacheMissError | undefined {
  if (error instanceof CacheMissError) return error;
  if (depth > 5 || typeof error !== "object" || error === null) return undefined;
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
}

/** Reads `--case <id>` and `--fresh` from the command line; any other argument is refused. */
export function parseEvalArgs(argv: readonly string[]): EvalArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: { case: { type: "string" }, fresh: { type: "boolean", default: false } },
    strict: true,
    allowPositionals: false,
  });
  return { ...(values.case === undefined ? {} : { caseId: values.case }), fresh: values.fresh };
}
