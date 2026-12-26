import type { PgBoss } from "pg-boss";

export const INBOX_POLL_QUEUE = "inbox-poll";
/** The one key every poll job carries, so the queue's policy counts them as one chain. */
export const INBOX_POLL_SINGLETON_KEY = "inbox";

/**
 * Polls the Inbox every `pollSeconds` on a pg-boss queue. pg-boss cron schedules are minute-granular
 * by default and demos want 10–15 seconds, so each poll queues the next one itself, `pollSeconds`
 * after it starts.
 *
 * The queue's `stately` policy with one singleton key allows one queued poll and one active poll:
 * a poll never starts while another is running, and starting a second worker adds no second chain.
 * A worker that dies mid-poll stops its heartbeat, so pg-boss fails that poll within about a minute
 * and a half (a 30-second heartbeat, checked every minute) and the queued one runs. If a next poll
 * can't be queued (the database is briefly down), a check every `requeueCheckSeconds` queues it
 * again; while one is queued, that send does nothing. Returns a function that stops the check.
 */
export async function startInboxPolling(input: {
  boss: PgBoss;
  /** `INBOX_POLL_SECONDS`. */
  pollSeconds: number;
  /** One sync. Expected to settle its own Gmail failures; a throw fails the job, which isn't retried. */
  poll: () => Promise<void>;
  /** How often the worker looks for a due poll. pg-boss's default is 2 seconds. */
  pollingIntervalSeconds?: number;
  /** How often to check a next poll is queued. Defaults to a minute. */
  requeueCheckSeconds?: number;
}): Promise<{ stop: () => void }> {
  const { boss, pollSeconds } = input;
  const queueNext = (startAfter: number) =>
    boss.send(INBOX_POLL_QUEUE, null, { singletonKey: INBOX_POLL_SINGLETON_KEY, startAfter });

  await boss.createQueue(INBOX_POLL_QUEUE, {
    policy: "stately",
    heartbeatSeconds: 30,
    // The next poll is already queued, so a retry would only run a second sync straight after.
    retryLimit: 0,
    // A resync reads up to a few hundred messages; nothing else comes close.
    expireInSeconds: 30 * 60,
  });
  await boss.work(INBOX_POLL_QUEUE, { pollingIntervalSeconds: input.pollingIntervalSeconds ?? 2 }, async () => {
    // Queued before the sync so a failed sync can't break the chain.
    await queueNext(pollSeconds);
    await input.poll();
  });
  // Starts the chain now, or does nothing when a poll is already queued.
  await queueNext(0);

  const check = setInterval(() => {
    queueNext(pollSeconds).catch(() => undefined);
  }, (input.requeueCheckSeconds ?? 60) * 1000);
  check.unref();
  return { stop: () => clearInterval(check) };
}
