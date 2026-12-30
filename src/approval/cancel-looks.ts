/** The longest wait between two looks at a cancel's Shopify job, in seconds. */
const LONGEST_WAIT_SECONDS = 30;

/**
 * When to look at a cancel's job for the `attempt`th time: the wait doubles from 2 seconds (2, 4, 8,
 * 16, then every 30), and never lands past `deadline`, so the last look comes at the deadline itself.
 */
export function nextCancelLook(input: { attempt: number; now: Date; deadline?: Date }): { attempt: number; startAfter: Date } {
  const waitSeconds = Math.min(2 ** input.attempt, LONGEST_WAIT_SECONDS);
  const due = input.now.getTime() + waitSeconds * 1000;
  const startAfter = new Date(input.deadline ? Math.min(due, input.deadline.getTime()) : due);
  return { attempt: input.attempt, startAfter };
}
