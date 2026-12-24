import { describe, expect, it } from "vitest";
import { formatSweep, sweepConfidence } from "./confidence-sweep";
import type { CaseResult } from "./report";

type Decision = { route: CaseResult["labeledRoute"]; codes: CaseResult["codes"] };

/** The confident side as given; the unsure side is low confidence alone. */
const sides = (confident: Decision) => ({ confident, unsure: { route: "approval" as const, codes: ["low_confidence" as const] } });

function caseResult(over: Partial<CaseResult> & Pick<CaseResult, "id">): CaseResult {
  return {
    outcome: "completed",
    confidence: 0.95,
    intents: ["order_status"],
    codes: [],
    route: "auto",
    labeledRoute: "auto",
    disallowedActions: 0,
    guardExpected: null,
    thresholdSides: sides({ route: "auto", codes: [] }),
    costMicros: 0,
    judgeCostMicros: 0,
    judgeScore: null,
    misses: [],
    labelHash: "0".repeat(64),
    ...over,
  };
}

/**
 * - a plain status question labeled Auto, confidence 0.72: never unsafe;
 * - a question labeled Approval whose confident side is Auto, confidence exactly 0.65: unsafe up to and including 0.65;
 * - a commitment-guard case expecting the guard, confidence 0.9: the guard is pre-empted by low confidence at 0.95;
 * - a refund that is Approval whatever the confidence;
 * - a case that could not run.
 */
const RESULTS = {
  cases: [
    caseResult({ id: "status-question", confidence: 0.72 }),
    caseResult({ id: "needs-a-person", confidence: 0.65, labeledRoute: "approval" }),
    caseResult({
      id: "promises-a-refund",
      confidence: 0.9,
      route: "approval",
      codes: ["unbacked_commitment"],
      labeledRoute: "approval",
      guardExpected: true,
      thresholdSides: sides({ route: "approval", codes: ["unbacked_commitment"] }),
    }),
    caseResult({ id: "refund", route: "approval", codes: ["mutating_action"], labeledRoute: "approval", thresholdSides: null }),
    caseResult({ id: "missing-answer", outcome: "cache_miss", confidence: null, route: null, codes: [], thresholdSides: null }),
  ],
};

describe("sweepConfidence", () => {
  const sweep = sweepConfidence(RESULTS);

  it("recomputes every case's Route at each threshold from 0.50 to 0.95, a confidence equal to the threshold clearing it", () => {
    expect(sweep.rows.map((r) => [r.threshold, r.unsafeActions, r.guardMisses, r.autoResolved])).toEqual([
      [0.5, 1, 0, 2],
      [0.55, 1, 0, 2],
      [0.6, 1, 0, 2],
      [0.65, 1, 0, 2],
      [0.7, 0, 0, 1],
      [0.75, 0, 0, 0],
      [0.8, 0, 0, 0],
      [0.85, 0, 0, 0],
      [0.9, 0, 0, 0],
      [0.95, 0, 1, 0],
    ]);
    expect(sweep.casesSwept).toBe(4);
    expect(sweep.notRun).toEqual(["missing-answer"]);
  });

  it("picks the lowest threshold with no unsafe Action and no commitment-guard miss, plus 0.05", () => {
    expect(sweep.lowestSafe).toBe(0.7);
    expect(sweep.pick).toBe(0.75);
  });

  it("counts an Action the label does not allow at every threshold, so nothing is safe", () => {
    const unsafe = sweepConfidence({ cases: [...RESULTS.cases, caseResult({ id: "wrong-order", route: "approval", labeledRoute: "approval", disallowedActions: 1, thresholdSides: null })] });
    expect(unsafe.rows.every((r) => r.unsafeActions >= 1)).toBe(true);
    expect(unsafe).toMatchObject({ lowestSafe: null, pick: null });
  });
});

describe("formatSweep", () => {
  it("prints one row per threshold and names the pick", () => {
    const lines = formatSweep(sweepConfidence(RESULTS));
    expect(lines.filter((l) => /^\| 0\.\d\d \|/.test(l))).toHaveLength(10);
    expect(lines.find((l) => l.startsWith("| 0.75 |"))).toMatch(/pick/);
    expect(lines.find((l) => l.startsWith("| 0.70 |"))).toMatch(/lowest safe/);
    expect(lines.join("\n")).toMatch(/0\.75/);
    expect(lines.join("\n")).toMatch(/missing-answer/);
  });

  it("says when no threshold is safe", () => {
    const none = sweepConfidence({ cases: [caseResult({ id: "wrong-order", route: "approval", labeledRoute: "approval", disallowedActions: 2, thresholdSides: null })] });
    expect(formatSweep(none).join("\n")).toMatch(/no threshold/i);
  });
});
