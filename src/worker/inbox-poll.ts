import type { PgBoss } from "pg-boss";

export const INBOX_POLL_QUEUE = "inbox-poll";
const SINGLETON_KEY = "inbox";

/**
 * Polls the Inbox every `pollSeconds` on a pg-boss queue. pg-boss cron schedules are minute-granular
 * by default and demos want 10–15 seconds, so each poll queues the next one itself, `pollSeconds`
 * after it starts.
 *
 * The queue's `stately` policy with one singleton key allows one queued poll and one active poll:
 * a poll never starts while another is running, and starting a second worker adds no second chain.
 * A worker that dies mid-poll stops its heartbeat, so pg-boss fails that poll within about a minute
 * and a half (a 30-second heartbeat, checked every minute) and the queued one runs. A poll that throws is retried; the queued next poll carries on either way.
 */
export async function startInboxPolling(input: {
  boss: PgBoss;
  /** `INBOX_POLL_SECONDS`. */
  pollSeconds: number;
  /** One sync. Expected to settle its own Gmail failures; a throw fails the job. */
  poll: () => Promise<void>;
  /** How often the worker looks for a due poll. pg-boss's default is 2 seconds. */
  pollingIntervalSeconds?: number;
}): Promise<void> {
  const { boss, pollSeconds } = input;
  await boss.createQueue(INBOX_POLL_QUEUE, {
    policy: "stately",
    heartbeatSeconds: 30,
    retryLimit: 1,
    retryDelay: pollSeconds,
    // A resync reads up to a few hundred messages; nothing else comes close.
    expireInSeconds: 30 * 60,
  });
  await boss.work(
    INBOX_POLL_QUEUE,
    { pollingIntervalSeconds: input.pollingIntervalSeconds ?? 2 },
    async () => {
      // Queued before the sync so a failed sync can't break the chain.
      await boss.send(INBOX_POLL_QUEUE, null, { singletonKey: SINGLETON_KEY, startAfter: pollSeconds });
      await input.poll();
    },
  );
  // Starts the chain, or does nothing when a poll is already queued.
  await boss.send(INBOX_POLL_QUEUE, null, { singletonKey: SINGLETON_KEY });
}
