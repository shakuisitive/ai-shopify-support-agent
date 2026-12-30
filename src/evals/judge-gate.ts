/**
 * One judge score is noisy: a correct reply sometimes gets a low one. A reply scored below the
 * gate's lowest judge score is judged twice more on the same reply text, and the gate uses the
 * median of the three, for the lowest-score gate only: the judge mean and the agreement with hand
 * scores use first scores. Every score is kept and reported, so a re-judge never hides a low score.
 */
import type { JudgeScore } from "./judge";

/** How many times in all a reply scored below the threshold is judged. Odd, so there is one median. */
export const JUDGE_SAMPLES = 3;

/** Whether a first score is low enough to be judged again. */
export function needsRejudge(overall: number, minJudgeScore: number): boolean {
  return overall < minJudgeScore;
}

/** The middle of an odd number of scores. */
export function medianScore(scores: readonly number[]): number {
  if (scores.length % 2 === 0) throw new Error(`a median needs an odd number of scores, not ${scores.length}`);
  return [...scores].sort((a, b) => a - b)[(scores.length - 1) / 2]!;
}

/** A scored judge outcome: the first score, and the re-judges when it was low. */
export interface ScoredJudge {
  kind: "scored";
  score: JudgeScore;
  /** The later scores of the same reply text; absent when the first score was not re-judged. */
  rejudges?: JudgeScore[];
  /** A re-judge found no recorded answer or failed; the first score stands alone and the failure is reported. */
  rejudgeFailure?: { kind: "cache_miss"; key: string } | { kind: "failed"; error: string };
}

/** Every overall score the reply got, first one first. */
export function judgeScoresOf(outcome: ScoredJudge): number[] {
  return [outcome.score, ...(outcome.rejudges ?? [])].map((s) => s.overall);
}

/** The score the gate uses: the one score, or the median of a re-judged reply's scores. */
export function gatedJudgeScore(outcome: ScoredJudge): number {
  return medianScore(judgeScoresOf(outcome));
}
