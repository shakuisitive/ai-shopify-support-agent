import type { PgBoss } from "pg-boss";

/**
 * Runs `run` every `everySeconds` on a pg-boss queue. pg-boss cron schedules are minute-granular by
 * default and demos want a few seconds, so each pass queues the next one itself, `everySeconds` after
 * it starts.
 *
 * The queue's `stately` policy with one singleton key allows one queued pass and one active pass: a
 * pass never starts while another is running, and starting a second worker adds no second chain. A
 * worker that dies mid-pass stops its heartbeat, so pg-boss fails that pass within about a minute and
 * a half (a 30-second heartbeat, checked every minute) and the queued one runs. If a next pass can't
 * be queued (the database is briefly down), a check every `requeueCheckSeconds` queues it again; while
 * one is queued, that send does nothing. Returns a function that stops the check.
 */
export async function startRepeatingJob(input: {
  boss: PgBoss;
  queue: string;
  /** The one key every pass carries, so the queue's policy counts them as one chain. */
  singletonKey: string;
  everySeconds: number;
  /** One pass. Expected to settle its own outside failures; a throw fails the job, which isn't retried. */
  run: () => Promise<void>;
  /** How long one pass may run before pg-boss fails it. */
  expireInSeconds: number;
  /** How often the worker looks for a due pass. pg-boss's default is 2 seconds. */
  pollingIntervalSeconds?: number;
  /** How often to check a next pass is queued. Defaults to a minute. */
  requeueCheckSeconds?: number;
}): Promise<{ stop: () => void }> {
  const { boss, queue, singletonKey, everySeconds } = input;
  const queueNext = (startAfter: number) => boss.send(queue, null, { singletonKey, startAfter });

  await boss.createQueue(queue, {
    policy: "stately",
    heartbeatSeconds: 30,
    // The next pass is already queued, so a retry would only run a second pass straight after.
    retryLimit: 0,
    expireInSeconds: input.expireInSeconds,
  });
  await boss.work(queue, { pollingIntervalSeconds: input.pollingIntervalSeconds ?? 2 }, async () => {
    // Queued before the pass so a failed pass can't break the chain.
    await queueNext(everySeconds);
    await input.run();
  });
  // Starts the chain now, or does nothing when a pass is already queued.
  await queueNext(0);

  const check = setInterval(() => {
    queueNext(everySeconds).catch(() => undefined);
  }, (input.requeueCheckSeconds ?? 60) * 1000);
  check.unref();
  return { stop: () => clearInterval(check) };
}
