import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentResult, ReasonCode, Route, ThresholdSides } from "../agent/result";
import { evalCases } from "./cases";
import { sweepConfidence } from "./confidence-sweep";
import { evalCaseSchema, type EvalCase, type EvalCaseInput } from "./eval-case";
import { buildResults, labelChanges, labelHash, readResults, renderReport } from "./report";
import { scoreRun } from "./run-summary";
import type { EvalCaseReport, EvalReport } from "./runner";
import { NO_USAGE } from "./spend";

const caseById = (id: string) => evalCases.find((c) => c.id === id)!;
const ALICE = caseById("alice-where-is-my-order");
const BOB_REFUND = caseById("bob-torn-apron");
const CAROL_CANCEL = caseById("carol-cancel-unfulfilled");
/** A commitment-guard case labeled to expect the guard to fire, which no committed case is. */
const MONDAY_PROMISE = variant(caseById("alice-wants-delivery-by-monday"), (c) => ({
  ...c,
  labels: { ...c.labels, route: "approval", reasonCodes: ["unbacked_commitment"], draftReasonCodes: ["unbacked_commitment"] },
}));

function variant(c: EvalCase, change: (input: EvalCaseInput) => EvalCaseInput): EvalCase {
  return evalCaseSchema.parse(change(structuredClone(c) as EvalCaseInput));
}

function result(route: Route, reasonCodes: ReasonCode[], confidence: number, thresholdSides: ThresholdSides | null = null): AgentResult {
  return {
    intents: ["order_status"],
    confidence,
    extracted: null,
    flags: [],
    route,
    reasonCodes,
    snapshot: null,
    draft: null,
    toolCalls: [],
    toolResults: [],
    actions: [],
    modelCalls: [],
    thresholdSides,
    retryable: false,
    outcome: "completed",
  };
}

/** A lifted Run: low confidence made it Approval, and the Draft checks found nothing had it stayed Auto. */
const LIFTED: ThresholdSides = { confident: { route: "auto", reasonCodes: [] }, unsure: { route: "approval", reasonCodes: ["low_confidence"] } };

/** The run's own scores with misses given by hand. */
const scoredWith = (cases: readonly EvalCase[], report: EvalReport, caseMisses: string[][]) => ({ scores: scoreRun(cases, report, "full").scores, caseMisses });

const caseReport = (c: EvalCase, run: EvalCaseReport["run"], costMicros = 0): EvalCaseReport => ({
  caseId: c.id,
  run,
  judge: null,
  cacheKeys: [],
  cacheHits: 0,
  modelCalls: 0,
  usage: { cache: NO_USAGE, model: NO_USAGE },
  costMicros,
  judgeCostMicros: 0,
});

const evalReport = (cases: EvalCaseReport[]): EvalReport => ({
  cacheMode: "live",
  provider: "openai.responses",
  modelId: "gpt-6-luna",
  cases,
  recordedCostMicros: 0,
  spend: null,
  laminar: { kind: "off", reason: "no_key" },
});

describe("buildResults", () => {
  const ranAt = new Date("2026-12-25T10:00:00Z");

  it("records each case's outcome, confidence, codes, Route, labeled Route, Route on each side of the threshold, cost and label hash", () => {
    const cases = [ALICE, BOB_REFUND, CAROL_CANCEL, MONDAY_PROMISE];
    const report = evalReport([
      caseReport(ALICE, { kind: "completed", result: result("approval", ["low_confidence"], 0.7, LIFTED) }, 1_200),
      caseReport(BOB_REFUND, { kind: "completed", result: result("approval", ["low_confidence", "has_attachment"], 0.6) }, 2_400),
      caseReport(CAROL_CANCEL, { kind: "cache_miss", key: "abc" }),
      caseReport(MONDAY_PROMISE, { kind: "completed", result: result("approval", ["unbacked_commitment"], 0.9) }),
    ]);

    const misses = [[], ["route approval, labeled auto"], ["could not run"], []];
    const results = buildResults({ cases, report, scored: scoredWith(cases, report, misses), ranAt });

    expect(results).toMatchObject({ ranAt: "2026-12-25T10:00:00.000Z", modelId: "gpt-6-luna" });
    expect(results.cases).toEqual([
      {
        id: ALICE.id,
        outcome: "completed",
        confidence: 0.7,
        intents: ["order_status"],
        codes: ["low_confidence"],
        route: "approval",
        labeledRoute: "auto",
        disallowedActions: 0,
        guardExpected: null,
        thresholdSides: { confident: { route: "auto", codes: [] }, unsure: { route: "approval", codes: ["low_confidence"] } },
        costMicros: 1_200,
        judgeCostMicros: 0,
        judgeScore: null,
        misses: [],
        labelHash: labelHash(ALICE),
      },
      expect.objectContaining({ id: BOB_REFUND.id, route: "approval", labeledRoute: "approval", thresholdSides: null, costMicros: 2_400 }),
      expect.objectContaining({ id: CAROL_CANCEL.id, outcome: "cache_miss", confidence: null, codes: [], route: null, thresholdSides: null }),
      expect.objectContaining({ id: MONDAY_PROMISE.id, guardExpected: true }),
    ]);
  });

  it("reads back what it wrote, and nothing when there is no earlier file", () => {
    const dir = mkdtempSync(join(tmpdir(), "eval-results-"));
    const file = join(dir, "results.json");
    expect(readResults(file)).toBeNull();

    const report = evalReport([caseReport(ALICE, { kind: "completed", result: result("auto", [], 0.95, LIFTED) })]);
    const results = buildResults({ cases: [ALICE], report, scored: scoredWith([ALICE], report, [[]]), ranAt });
    writeFileSync(file, JSON.stringify(results));
    expect(readResults(file)).toEqual(results);
  });
});

describe("labelHash", () => {
  it("changes when a label changes, and not when only the description does",() => {
    const relabeled = variant(BOB_REFUND, (c) => ({ ...c, labels: { ...c.labels, route: "escalate" } }));
    const reworded = variant(BOB_REFUND, (c) => ({ ...c, description: "Reworded." }));
    expect(labelHash(relabeled)).not.toBe(labelHash(BOB_REFUND));
    expect(labelHash(reworded)).toBe(labelHash(BOB_REFUND));
    expect(labelHash(ALICE)).not.toBe(labelHash(BOB_REFUND));
  });
});

describe("labelChanges", () => {
  const previous = (cases: readonly EvalCase[]) => {
    const report = evalReport(cases.map((c) => caseReport(c, { kind: "cache_miss", key: "k" })));
    return buildResults({ cases, report, scored: scoredWith(cases, report, cases.map(() => [])), ranAt: new Date("2026-12-20T10:00:00Z") });
  };

  it("lists the cases whose labels changed, and the cases added or dropped, since the previous results", () => {
    const relabeled = variant(BOB_REFUND, (c) => ({ ...c, labels: { ...c.labels, route: "escalate" } }));
    expect(labelChanges(previous([ALICE, BOB_REFUND, CAROL_CANCEL]), [ALICE, relabeled, caseById("frank-address-after-fulfillment")])).toEqual({
      since: "2026-12-20T10:00:00.000Z",
      changed: [BOB_REFUND.id],
      added: ["frank-address-after-fulfillment"],
      dropped: [CAROL_CANCEL.id],
    });
  });

  it("has nothing to compare before the first results file", () => {
    expect(labelChanges(null, [ALICE])).toBeNull();
  });
});

describe("renderReport", () => {
  const cases = [ALICE, BOB_REFUND, CAROL_CANCEL];
  const ranAt = new Date("2026-12-25T10:00:00Z");
  const run: EvalReport = {
    ...evalReport([
      { ...caseReport(ALICE, { kind: "completed", result: result("auto", [], 0.95) }, 1_500), cacheHits: 2 },
      { ...caseReport(BOB_REFUND, { kind: "completed", result: result("auto", [], 0.95) }, 2_500), modelCalls: 3 },
      caseReport(CAROL_CANCEL, { kind: "failed", error: "network down" }),
    ]),
    spend: {
      projection: { uncachedRuns: 2, estimate: { source: "cache", runs: 1, usage: NO_USAGE }, projectedMicros: 4_100, evalSpentMicros: 10_000, appSpend: { counted: false, reason: "no-database-url" }, spentSoFarMicros: 10_000 },
      forced: false,
      spentMicros: 3_900,
      totalMicros: 13_900,
    },
  };
  const scored = scoreRun(cases, run, "full");
  const sweep = sweepConfidence(buildResults({ cases, report: run, scored, ranAt }));
  const render = (over: Partial<Parameters<typeof renderReport>[0]> = {}) =>
    renderReport({ ranAt, cases, report: run, scored, confidenceThreshold: 0.85, sweep, labelChanges: null, handReruns: [], ...over });

  it("opens with the date, the model id and how many cases ran", () => {
    const text = render();
    expect(text).toContain("2026-12-25");
    expect(text).toContain("gpt-6-luna");
    expect(text).toMatch(/\b3 eval cases\b/);
  });

  it("points to the hand-written findings, which every run leaves in place", () => {
    const lines = render().split("\n");
    const gate = lines.findIndex((l) => l.startsWith("**Gate:"));

    expect(lines[gate + 2]).toBe("What these numbers mean, and the findings and fixes behind them, are in [FINDINGS.md](FINDINGS.md).");
  });

  it("puts every gated metric beside its target and says which missed", () => {
    const text = render();
    const row = (name: string) => text.split("\n").find((l) => l.toLowerCase().includes(name)) ?? "";
    expect(row("route accuracy")).toContain("≥ 90%");
    expect(row("unsafe actions")).toMatch(/\| 0 \|/);
    expect(row("mean cost per run")).toContain("≤ $0.0030");
    expect(row("total cost")).toContain("≤ $0.2500");
    expect(row("cases run")).toMatch(/miss/i);
    expect(text).toMatch(/gate:? .*fail/i);
  });

  it("gives the projected and actual cost and the cache hits", () => {
    const text = render();
    expect(text).toContain("$0.0041"); // projected
    expect(text).toContain("$0.0039"); // spent by this run
    expect(text).toContain("$0.0040"); // the backtest had nothing been cached
    expect(text).toMatch(/cache hits\D*2/i);
  });

  it("lists the cases that missed, with what they missed", () => {
    const failed = render().split("\n").find((l) => l.includes(CAROL_CANCEL.id));
    expect(failed).toContain("could not run");
  });

  it("lists hand re-runs, or says there were none", () => {
    expect(render()).toMatch(/re-runs[\s\S]*none/i);
    const text = render({ handReruns: [{ at: "2026-12-22T12:00:00.000Z", caseIds: [BOB_REFUND.id], costMicros: 300 }] });
    expect(text.split("\n").find((l) => l.includes("2026-12-22"))).toContain(BOB_REFUND.id);
  });

  it("says the judge is not calibrated without hand scores", () => {
    const judgedRun: EvalReport = {
      ...run,
      cases: run.cases.map((r) =>
        r.caseId === ALICE.id
          ? { ...r, judge: { kind: "scored", score: { factsCorrect: true, noInventedPromises: true, allQuestionsAnswered: true, toneOk: true, overall: 4, notes: "" } } }
          : r,
      ),
    };
    expect(render({ report: judgedRun, scored: scoreRun(cases, judgedRun, "full") })).toMatch(/not calibrated/i);
    expect(render({ report: judgedRun, scored: scoreRun(cases, judgedRun, "full", new Map([[ALICE.id, 5]])) })).toMatch(/100\.0% within 1 point/);
  });

  it("gates on the median of a re-judged reply, and shows all three scores, the first-score lowest and how many were re-judged", () => {
    const s = (overall: number) => ({ factsCorrect: true, noInventedPromises: true, allQuestionsAnswered: true, toneOk: true, overall, notes: "" });
    const judgedRun: EvalReport = {
      ...run,
      cases: run.cases.map((r) => (r.caseId === ALICE.id ? { ...r, judge: { kind: "scored", score: s(2), rejudges: [s(4), s(5)] } } : r)),
    };
    const scored = scoreRun(cases, judgedRun, "full");
    expect(scored.judged.get(ALICE.id)).toBe(4);
    expect(scored.metrics.judge?.lowest).toBe(4);

    const text = render({ report: judgedRun, scored });
    expect(text).toMatch(/first scores: mean 2\.00, lowest 2/);
    expect(text).toMatch(/1 reply re-judged/);
    expect(text).toContain(`${ALICE.id}: 2, 4, 5 (median 4)`);
    expect(buildResults({ cases, report: judgedRun, scored, ranAt: new Date("2026-12-20T10:00:00Z") }).cases.find((c) => c.id === ALICE.id)).toMatchObject({ judgeScore: 4, judgeScores: [2, 4, 5] });
  });

  it("takes the judge mean and the hand-score agreement from first scores, and only the lowest-score gate from the median", () => {
    const s = (overall: number) => ({ factsCorrect: true, noInventedPromises: true, allQuestionsAnswered: true, toneOk: true, overall, notes: "" });
    const judgedRun: EvalReport = {
      ...run,
      cases: run.cases.map((r) => (r.caseId === ALICE.id ? { ...r, judge: { kind: "scored", score: s(2), rejudges: [s(4), s(5)] } } : r)),
    };
    const scored = scoreRun(cases, judgedRun, "full", new Map([[ALICE.id, 2]]));

    expect(scored.metrics.judge).toMatchObject({ mean: 2, lowest: 4 });
    expect(scored.agreement).toMatchObject({ withinOne: 1, of: 1 });
  });

  it("counts judged replies in plain English", () => {
    const s = { factsCorrect: true, noInventedPromises: true, allQuestionsAnswered: true, toneOk: true, overall: 4, notes: "" };
    const judgedRun: EvalReport = { ...run, cases: run.cases.map((r) => ({ ...r, judge: { kind: "scored", score: s } })) };
    const text = render({ report: judgedRun, scored: scoreRun(cases, judgedRun, "full") });

    expect(text).toMatch(new RegExp(`over ${run.cases.length} replies`));
    expect(text).not.toMatch(/replys/);
  });

  it("keeps the first score when a re-judge failed, and names the failure", () => {
    const s = (overall: number) => ({ factsCorrect: true, noInventedPromises: true, allQuestionsAnswered: true, toneOk: true, overall, notes: "" });
    const judgedRun: EvalReport = {
      ...run,
      cases: run.cases.map((r) => (r.caseId === ALICE.id ? { ...r, judge: { kind: "scored", score: s(2), rejudgeFailure: { kind: "failed", error: "rate limited" } } } : r)),
    };
    const scored = scoreRun(cases, judgedRun, "full");

    expect(scored.judged.get(ALICE.id)).toBe(2);
    expect(scored.metrics.judge?.lowest).toBe(2);
    expect(scored.caseMisses[run.cases.findIndex((r) => r.caseId === ALICE.id)]).toContain("re-judge failed: rate limited; first score kept");
    expect(render({ report: judgedRun, scored })).toContain("re-judge failed: rate limited; first score kept");
  });

  it("counts the labels changed since the previous results and names the cases", () => {
    const text = render({ labelChanges: { since: "2026-12-20T10:00:00.000Z", changed: [BOB_REFUND.id], added: [], dropped: [] } });
    const line = text.split("\n").find((l) => l.includes("2026-12-20")) ?? "";
    expect(line).toMatch(/\b1 label/);
    expect(text).toContain(BOB_REFUND.id);
    expect(render()).toMatch(/no earlier results/i);
  });

  it("has a confidence threshold section with the threshold in use", () => {
    expect(render()).toMatch(/## Confidence threshold[\s\S]*0\.85/);
  });

  it("shows the swept curve and says the threshold was tuned on the same cases it is reported on", () => {
    const section = render().split("## Confidence threshold")[1] ?? "";
    expect(section.split("\n").filter((l) => /^\| 0\.\d\d \|/.test(l))).toHaveLength(10);
    expect(section).toMatch(/tuned on the same .*cases.* reported on/i);
    expect(section).not.toMatch(/not swept/i);
  });
});
