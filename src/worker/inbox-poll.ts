import type { PgBoss } from "pg-boss";
import { startRepeatingJob } from "./repeating-job";

export const INBOX_POLL_QUEUE = "inbox-poll";
/** The one key every poll job carries, so the queue's policy counts them as one chain. */
export const INBOX_POLL_SINGLETON_KEY = "inbox";

/**
 * Polls the Inbox every `pollSeconds` on its own repeating pg-boss queue (see `startRepeatingJob`):
 * one poll at a time across every worker, the next queued `pollSeconds` after one starts, and queued
 * again by a periodic check if that send was lost. Returns a function that stops the check.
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
  return startRepeatingJob({
    boss: input.boss,
    queue: INBOX_POLL_QUEUE,
    singletonKey: INBOX_POLL_SINGLETON_KEY,
    everySeconds: input.pollSeconds,
    run: input.poll,
    // A resync reads up to a few hundred messages; nothing else comes close.
    expireInSeconds: 30 * 60,
    pollingIntervalSeconds: input.pollingIntervalSeconds,
    requeueCheckSeconds: input.requeueCheckSeconds,
  });
}
