import { describe, expect, it } from "vitest";
import { gatedJudgeScore, judgeScoresOf, JUDGE_SAMPLES, medianScore, needsRejudge } from "./judge-gate";

const score = (overall: number) => ({ factsCorrect: true, noInventedPromises: true, allQuestionsAnswered: true, toneOk: true, overall, notes: "" });

describe("needsRejudge", () => {
  it.each([
    [1, true],
    [2, true],
    [3, false],
    [5, false],
  ])("re-judges a score of %i against a threshold of 3: %s", (overall, expected) => {
    expect(needsRejudge(overall, 3)).toBe(expected);
  });
});

describe("medianScore", () => {
  it.each([
    [[4], 4],
    [[2, 5, 3], 3],
    [[2, 2, 5], 2],
    [[1, 4, 4], 4],
    [[5, 3, 2], 3],
  ])("of %j is %i", (scores, expected) => {
    expect(medianScore(scores)).toBe(expected);
  });

  it("refuses an even or empty list, which has no single middle score", () => {
    expect(() => medianScore([])).toThrow();
    expect(() => medianScore([2, 4])).toThrow();
  });
});

describe("the gated judge score", () => {
  it("is the one score of a reply that was not re-judged", () => {
    const outcome = { kind: "scored" as const, score: score(4) };
    expect(judgeScoresOf(outcome)).toEqual([4]);
    expect(gatedJudgeScore(outcome)).toBe(4);
  });

  it("is the median of all three scores of a re-judged reply, the first one included", () => {
    const outcome = { kind: "scored" as const, score: score(2), rejudges: [score(4), score(3)] };
    expect(judgeScoresOf(outcome)).toEqual([2, 4, 3]);
    expect(gatedJudgeScore(outcome)).toBe(3);
  });

  it("keeps a low score that the re-judges confirm", () => {
    expect(gatedJudgeScore({ kind: "scored", score: score(2), rejudges: [score(2), score(5)] })).toBe(2);
  });

  it("judges a low reply three times in all", () => {
    expect(JUDGE_SAMPLES).toBe(3);
  });
});
