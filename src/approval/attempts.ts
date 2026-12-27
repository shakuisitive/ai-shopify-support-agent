import type { RunOutcome } from "../ledger/runs";

/** A store outage or an agent error is tried this many times, each attempt its own Run, before the Operator gets the Ticket. */
export const MAX_ATTEMPTS = 3;

/** The two delays between attempts, in seconds: before attempt 2, then before attempt 3. */
export type RetryDelaysSeconds = readonly [number, number];

/** What the schedule reads from the Ticket's latest Run. */
export interface PriorRun {
  outcome: RunOutcome;
  retryable: boolean;
  attempt: number;
  finishedAt: Date;
}

/** Whether a Run failed in a way another attempt may fix: Shopify couldn't be reached, or the agent call threw. */
export const isRetryableFailure = (run: Pick<PriorRun, "outcome" | "retryable">): boolean =>
  run.retryable && (run.outcome === "store_unavailable" || run.outcome === "error");

/**
 * The attempt number of the next Run on a Ticket and when it is due, from its latest Run. After a
 * retryable failure below the last attempt, the next one is due that Run's finish plus the delay for
 * it; otherwise a new first attempt may start at once (`dueAt` null).
 */
export function nextAttempt(latest: PriorRun | null, delaysSeconds: readonly number[]): { attempt: number; dueAt: Date | null } {
  if (latest === null || !isRetryableFailure(latest) || latest.attempt >= MAX_ATTEMPTS) return { attempt: 1, dueAt: null };
  const delay = delaysSeconds[latest.attempt - 1];
  if (delay === undefined) throw new Error(`no retry delay for attempt ${latest.attempt + 1}`);
  return { attempt: latest.attempt + 1, dueAt: new Date(latest.finishedAt.getTime() + delay * 1000) };
}
