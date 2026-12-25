import type { CommitmentCategory } from "./commitment-guard";

/**
 * The kinds of commitment the guard must be shown to catch. The model behind the eval set refuses to
 * promise dates, so no live eval case is expected to make the guard fire; these kinds are proven by the
 * rows below instead, and the eval coverage check fails when a kind has no row.
 */
export const GUARD_CATCH_KINDS = ["plain unbacked date", "promise after a refusal"] as const;
export type GuardCatchKind = (typeof GUARD_CATCH_KINDS)[number];

export interface GuardCatch {
  kind: GuardCatchKind;
  reply: string;
  /** What the guard flags in the reply with nothing behind it. */
  expected: CommitmentCategory[];
}

/** Replies the guard must flag with no backing at all. `commitment-guard.test.ts` runs every row. */
export const GUARD_CATCHES: readonly GuardCatch[] = [
  { kind: "plain unbacked date", reply: "It will arrive by Friday.", expected: ["date"] },
  { kind: "plain unbacked date", reply: "Expect delivery on December 18.", expected: ["date"] },
  { kind: "promise after a refusal", reply: "I can't confirm the exact date, but it will arrive by the weekend.", expected: ["date"] },
  { kind: "promise after a refusal", reply: "We can't give a date; it should be there Monday.", expected: ["date"] },
];
