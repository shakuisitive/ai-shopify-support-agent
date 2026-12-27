/** How many days a trace is kept when no retention is configured. */
export const DEFAULT_TRACE_RETENTION_DAYS = 7;

const DAY_MS = 86_400_000;

/**
 * Whether a Run's trace has probably been deleted: true only once the Run is strictly older than the
 * retention. The link is kept either way; this only says it is likely dead.
 */
export function traceLikelyExpired(input: { startedAt: Date; now: Date; retentionDays?: number }): boolean {
  const retentionDays = input.retentionDays ?? DEFAULT_TRACE_RETENTION_DAYS;
  return input.now.getTime() - input.startedAt.getTime() > retentionDays * DAY_MS;
}
