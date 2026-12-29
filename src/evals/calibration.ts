/**
 * Checks the judge against a person. The judge replies are hand-scored once, blind, before anyone
 * sees the judge's scores, and kept in a committed file keyed by eval case id. Agreement is the
 * share of replies where the judge's overall score is within 1 point of the hand score.
 */
import { z } from "zod";
import { slug } from "./orders";
import { readTextIfExists } from "./read-text";

/** The committed hand scores, relative to the repo root. Absent until the judge is calibrated. */
export const HAND_SCORES_FILE = "evals/hand-scores.json";

/** Agreement worth trusting the judge's mean on; reported, not gated. */
export const AGREEMENT_TARGET_PERCENT = 80;

const handScoresSchema = z.record(slug, z.number().int().min(1).max(5));

/** Each eval case's 1–5 overall hand score. */
export type HandScores = ReadonlyMap<string, number>;

/** The hand scores in `file`, or null when there is no such file. */
export function readHandScores(file: string): HandScores | null {
  const text = readTextIfExists(file);
  if (text === null) return null;
  return new Map(Object.entries(handScoresSchema.parse(JSON.parse(text))));
}

export type Agreement =
  | { calibrated: false }
  | {
      calibrated: true;
      /** Replies with both scores, at most 1 point apart. */
      withinOne: number;
      /** Replies with both scores. */
      of: number;
      /** Hand-scored eval cases with no judge score in this run. */
      notJudged: string[];
    };

/** How far the judge's overall scores agree with the hand scores; not calibrated without them. */
export function judgeAgreement(hand: HandScores | null, judged: ReadonlyMap<string, number>): Agreement {
  if (hand === null) return { calibrated: false };
  let withinOne = 0;
  let of = 0;
  const notJudged: string[] = [];
  for (const [caseId, handScore] of hand) {
    const judgeScore = judged.get(caseId);
    if (judgeScore === undefined) {
      notJudged.push(caseId);
      continue;
    }
    of += 1;
    if (Math.abs(judgeScore - handScore) <= 1) withinOne += 1;
  }
  return { calibrated: true, withinOne, of, notJudged };
}

export function formatAgreement(a: Agreement): string {
  if (!a.calibrated) return "judge agreement: not calibrated";
  const share = a.of === 0 ? "n/a" : `${((100 * a.withinOne) / a.of).toFixed(1)}%`;
  const missing = a.notJudged.length === 0 ? "" : `; hand-scored but not judged: ${a.notJudged.join(", ")}`;
  const below = a.of > 0 && a.withinOne * 100 < AGREEMENT_TARGET_PERCENT * a.of;
  const target = below ? `below the target of ≥ ${AGREEMENT_TARGET_PERCENT}%` : `target ≥ ${AGREEMENT_TARGET_PERCENT}%`;
  return `judge agreement ${share} within 1 point (${a.withinOne}/${a.of}), ${target}${missing}`;
}
