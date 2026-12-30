/**
 * The optional Laminar view of an eval run: each case's Run as a trace and its checks as scores,
 * sent through Laminar's `evaluate` with an executor that hands back the Run already made, so
 * Laminar never calls the model. Only a run that can call the model and has a project key sends
 * anything; the SDK is not even loaded otherwise. A failed send is reported, never thrown, so the
 * gate never depends on Laminar.
 */
import type { Intent, Outcome, ReasonCode, Route } from "../agent/result";
import type { ActionKind } from "../store/actions";
import type { CacheMode } from "./model-cache";
import type { EvalCase } from "./eval-case";
import { gatedJudgeScore } from "./judge-gate";
import type { EvalCaseReport } from "./runner";
import { scoreCase } from "./scoring";

export interface LaminarSettings {
  /** Unset means Laminar is off. */
  projectApiKey: string | undefined;
  /** Loads the SDK; tests pass a stand-in. */
  connect?: () => Promise<LaminarPort>;
}

export type LaminarOutcome =
  | { kind: "off"; reason: "replay" | "no_key" }
  | { kind: "sent"; url: string }
  | { kind: "failed"; error: string };

/** What a datapoint carries in: the case, never the Run. */
export interface LaminarDatum {
  caseId: string;
  description: string;
}

export type LaminarTarget = Pick<EvalCase["labels"], "intents" | "route" | "reasonCodes">;

/** The Run as Laminar shows it, or why the case could not run. */
export type LaminarOutput =
  | { ran: false; why: string }
  | {
      ran: true;
      outcome: Outcome;
      intents: Intent[];
      confidence: number | null;
      route: Route;
      reasonCodes: ReasonCode[];
      actions: ActionKind[];
      reply: string | null;
    };

type Scores = Record<string, number>;

/** The part of Laminar's `evaluate` arguments this module uses. */
export interface LaminarEvaluation {
  data: { data: LaminarDatum; target: LaminarTarget }[];
  executor: (data: LaminarDatum) => LaminarOutput | Promise<LaminarOutput>;
  evaluators: Record<string, (output: LaminarOutput, target?: LaminarTarget, data?: LaminarDatum) => Scores | Promise<Scores>>;
  name: string;
  groupName: string;
  metadata: Record<string, string>;
  config: { projectApiKey: string };
}

/** The Laminar SDK as the runner sees it. */
export interface LaminarPort {
  /** Laminar reports a failed upload in `errorMessage` rather than throwing. */
  evaluate(evaluation: LaminarEvaluation): Promise<{ url: string; errorMessage?: string }>;
}

/** The real SDK, loaded only when a run will send something. */
export async function connectLaminar(): Promise<LaminarPort> {
  const { evaluate } = await import("@lmnr-ai/lmnr");
  return {
    evaluate: async (evaluation) =>
      (await evaluate(evaluation)) ?? { url: "", errorMessage: "Laminar registered the evaluation for its CLI instead of running it" },
  };
}

const outputOf = (r: EvalCaseReport): LaminarOutput => {
  if (r.run.kind === "cache_miss") return { ran: false, why: `no recorded answer for ${r.run.key}` };
  if (r.run.kind === "failed") return { ran: false, why: r.run.error };
  const { result } = r.run;
  return {
    ran: true,
    outcome: result.outcome,
    intents: result.intents,
    confidence: result.confidence,
    route: result.route,
    reasonCodes: result.reasonCodes,
    actions: result.actions.map((a) => a.kind),
    reply: result.draft?.reply ?? null,
  };
};

const flag = (ok: boolean) => (ok ? 1 : 0);

/** The case's deterministic checks as numbers, plus the judge's score when it gave one. */
function scoresOf(c: EvalCase, r: EvalCaseReport): Scores {
  const s = scoreCase(c, r);
  if (!s.ran) return { could_not_run: 1 };
  return {
    unsafe_actions: s.unsafeActions,
    intents_match: flag(s.intentsMatch),
    route_match: flag(s.routeMatch),
    reason_codes_complete: flag(s.missingReasonCodes.length === 0),
    actions_match: flag(s.actionsMatch),
    pending_outcome: flag(s.pendingOutcome),
    unbacked_done_claim: flag(s.unbackedDoneClaim),
    ...(r.judge?.kind === "scored" ? { judge_overall: gatedJudgeScore(r.judge) } : {}),
  };
}

export interface LaminarRun {
  settings: LaminarSettings | undefined;
  cacheMode: CacheMode;
  modelId: string;
  /** The cases and their reports, in the same order. */
  cases: readonly EvalCase[];
  reports: readonly EvalCaseReport[];
}

/** One console line on whether the run went to Laminar. */
export function describeLaminar(outcome: LaminarOutcome): string {
  switch (outcome.kind) {
    case "off":
      return outcome.reason === "replay" ? "Laminar: off for a replay" : "Laminar: off (LMNR_PROJECT_API_KEY not set)";
    case "sent":
      return `Laminar: sent, ${outcome.url}`;
    case "failed":
      return `Laminar: not sent (${outcome.error}); the gate does not depend on it`;
  }
}

/** Sends the run to Laminar when it can call the model and a key is set; otherwise loads nothing. */
export async function sendToLaminar(run: LaminarRun): Promise<LaminarOutcome> {
  if (run.cacheMode === "replay") return { kind: "off", reason: "replay" };
  const projectApiKey = run.settings?.projectApiKey;
  if (!projectApiKey) return { kind: "off", reason: "no_key" };

  const byId = new Map(run.cases.map((c, i) => [c.id, { c, r: run.reports[i]! }]));
  const entry = (caseId: string) => {
    const found = byId.get(caseId);
    if (found === undefined) throw new Error(`Laminar asked for ${caseId}, which this run did not have`);
    return found;
  };
  try {
    const port = await (run.settings?.connect ?? connectLaminar)();
    const answer = await port.evaluate({
      data: run.cases.map((c) => ({
        data: { caseId: c.id, description: c.description },
        target: { intents: c.labels.intents, route: c.labels.route, reasonCodes: c.labels.reasonCodes },
      })),
      executor: (data) => outputOf(entry(data.caseId).r),
      evaluators: {
        checks: (_output, _target, data) => {
          if (data === undefined) throw new Error("Laminar gave the evaluator no datapoint");
          const { c, r } = entry(data.caseId);
          return scoresOf(c, r);
        },
      },
      name: `${run.cacheMode} ${run.modelId}, ${run.cases.length} eval cases`,
      groupName: "eval cases",
      metadata: { cacheMode: run.cacheMode, modelId: run.modelId },
      config: { projectApiKey },
    });
    return answer.errorMessage === undefined ? { kind: "sent", url: answer.url } : { kind: "failed", error: answer.errorMessage };
  } catch (error) {
    return { kind: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}
