import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatAgreement, HAND_SCORES_FILE, judgeAgreement, readHandScores } from "./calibration";
import { evalCases } from "./cases";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hand-scores-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (body: unknown) => {
  const file = join(dir, "hand-scores.json");
  writeFileSync(file, JSON.stringify(body));
  return file;
};

describe("readHandScores", () => {
  it("reads the overall hand score of each eval case by id", () => {
    expect(readHandScores(write({ "bob-torn-apron": 4, "alice-where-is-my-order": 5 }))).toEqual(
      new Map([
        ["bob-torn-apron", 4],
        ["alice-where-is-my-order", 5],
      ]),
    );
  });

  it("is null when there is no hand-score file", () => {
    expect(readHandScores(join(dir, "missing.json"))).toBeNull();
  });

  it.each([
    ["a score over 5", { "bob-torn-apron": 6 }],
    ["a score under 1", { "bob-torn-apron": 0 }],
    ["a half point", { "bob-torn-apron": 3.5 }],
    ["a score that is not a number", { "bob-torn-apron": "4" }],
  ])("refuses %s", (_name, body) => {
    expect(() => readHandScores(write(body))).toThrow();
  });
});

describe("judgeAgreement", () => {
  const judged = new Map([
    ["a", 5],
    ["b", 4],
    ["c", 2],
    ["d", 3],
  ]);

  it("is not calibrated without hand scores", () => {
    expect(judgeAgreement(null, judged)).toEqual({ calibrated: false });
    expect(formatAgreement({ calibrated: false })).toBe("judge agreement: not calibrated");
  });

  it("counts the replies whose judge score is within 1 point of the hand score", () => {
    const hand = new Map([
      ["a", 4], // within 1
      ["b", 4], // equal
      ["c", 4], // 2 apart
      ["d", 3], // equal
    ]);

    const agreement = judgeAgreement(hand, judged);

    expect(agreement).toEqual({ calibrated: true, withinOne: 3, of: 4, notJudged: [] });
    expect(formatAgreement(agreement)).toBe("judge agreement 75.0% within 1 point (3/4), below the target of ≥ 80%");
  });

  it("names hand-scored replies the judge did not score, and leaves them out of the count", () => {
    const agreement = judgeAgreement(new Map([["a", 5], ["z", 3]]), judged);

    expect(agreement).toEqual({ calibrated: true, withinOne: 1, of: 1, notJudged: ["z"] });
    expect(formatAgreement(agreement)).toBe("judge agreement 100.0% within 1 point (1/1), target ≥ 80%; hand-scored but not judged: z");
  });
});

describe("the committed hand-score file", () => {
  it("scores only judge cases, when it exists", () => {
    const hand = readHandScores(HAND_SCORES_FILE);
    const judgeCases = new Set(evalCases.filter((c) => c.tags.includes("judge")).map((c) => c.id));

    for (const id of hand?.keys() ?? []) expect(judgeCases, `${id} is not a judge case`).toContain(id);
  });
});
