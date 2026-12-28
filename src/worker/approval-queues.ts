import type { PgBoss } from "pg-boss";
import type { ApprovalJobs } from "../approval/jobs";
import { startRepeatingJob } from "./repeating-job";
import { withoutDetails } from "./without-details";

export const PROCESS_TICKET_QUEUE = "process-ticket";
export const EXECUTE_RUN_QUEUE = "execute-run";
export const SWEEP_QUEUE = "approval-sweep";
/** The one key every sweep pass carries, so the queue's policy counts them as one chain. */
export const SWEEP_SINGLETON_KEY = "sweep";

/** Tickets the worker runs side by side. Each is a few model calls, mostly waiting on the network. */
const PROCESS_TICKET_CONCURRENCY = 2;

/**
 * Creates the job queues the approval jobs are sent to, so a send never fails for want of its queue.
 *
 * `processTicket` is `stately` with the Ticket id as its singleton key: one job queued and one
 * running per Ticket, so a second send while one is queued returns null and two Runs never overlap
 * on a Ticket. It is never retried: the job looks again for the work on its next send, and the sweep
 * sends it again while Messages wait.
 *
 * `executeRun` is retried with backoff: each Action's claim keeps a retry from repeating an outside
 * call, and a retry picks up what the failed attempt hadn't claimed. `createQueue` leaves an
 * existing queue's options alone, so they are applied again with `updateQueue`.
 */
export async function createApprovalQueues(boss: PgBoss): Promise<void> {
  await boss.createQueue(PROCESS_TICKET_QUEUE, {
    policy: "stately",
    retryLimit: 0,
    heartbeatSeconds: 30,
    // A Run is a few model calls and Store reads, each with its own timeout; this is far past them.
    expireInSeconds: 15 * 60,
  });
  await boss.createQueue(EXECUTE_RUN_QUEUE, { policy: "standard", ...EXECUTE_RUN_RETRIES });
  await boss.updateQueue(EXECUTE_RUN_QUEUE, EXECUTE_RUN_RETRIES);
}

/** Up to three retries, 5 s, 10 s and 20 s after a failure; a job running past 10 minutes counts as failed. */
const EXECUTE_RUN_RETRIES = { retryLimit: 3, retryDelay: 5, retryBackoff: true, expireInSeconds: 10 * 60 } as const;

/** Queues `processTicket` for the Ticket. Null when a job for it is already queued. */
export function sendProcessTicket(boss: PgBoss, input: { ticketId: string; startAfter?: Date }): Promise<string | null> {
  return boss.send(
    PROCESS_TICKET_QUEUE,
    { ticketId: input.ticketId },
    { singletonKey: input.ticketId, ...(input.startAfter ? { startAfter: input.startAfter } : {}) },
  );
}

/** The approval jobs, sent through pg-boss. A send that finds a job already queued for the Ticket does nothing. */
export function pgBossApprovalJobs(boss: PgBoss): ApprovalJobs {
  return {
    executeRun: async ({ runId }) => {
      await boss.send(EXECUTE_RUN_QUEUE, { runId });
    },
    processTicket: async (input) => {
      await sendProcessTicket(boss, input);
    },
  };
}

function ticketIdOf(data: unknown): string | null {
  return stringField(data, "ticketId");
}

function stringField(data: unknown, name: string): string | null {
  if (typeof data !== "object" || data === null) return null;
  const value = (data as Record<string, unknown>)[name];
  return typeof value === "string" ? value : null;
}

/**
 * Works the `processTicket` and `executeRun` job queues and starts the sweep's chain, one pass every `sweepSeconds` (see
 * `startRepeatingJob`). Call `createApprovalQueues` first. Returns a function that stops the sweep's
 * requeue check.
 */
export async function startApprovalWorkers(input: {
  boss: PgBoss;
  /** Runs `processTicket` for one Ticket. A throw fails the job, which isn't retried. */
  processTicket: (ticketId: string) => Promise<void>;
  /** Runs `executeRun` for one Run. A throw fails the job, which is retried. */
  executeRun: (runId: string) => Promise<void>;
  /** One sweep pass. */
  sweep: () => Promise<void>;
  /** `SWEEP_SECONDS`. */
  sweepSeconds: number;
  log: (line: string) => void;
  /** How often the worker looks for due jobs. pg-boss's default is 2 seconds. */
  pollingIntervalSeconds?: number;
}): Promise<{ stop: () => void }> {
  const { boss, log } = input;
  const pollingIntervalSeconds = input.pollingIntervalSeconds ?? 2;

  await boss.work(PROCESS_TICKET_QUEUE, { pollingIntervalSeconds, localConcurrency: PROCESS_TICKET_CONCURRENCY }, async ([job]) => {
    const ticketId = ticketIdOf(job?.data);
    if (ticketId === null) {
      log("processTicket: a job with no Ticket id, completed without running");
      return;
    }
    await withoutDetails(`processTicket for Ticket ${ticketId}`, log, () => input.processTicket(ticketId));
  });

  await boss.work(EXECUTE_RUN_QUEUE, { pollingIntervalSeconds }, async ([job]) => {
    const runId = stringField(job?.data, "runId");
    if (runId === null) {
      log("executeRun: a job with no Run id, completed without running");
      return;
    }
    await withoutDetails(`executeRun for Run ${runId}`, log, () => input.executeRun(runId));
  });

  return startRepeatingJob({
    boss,
    queue: SWEEP_QUEUE,
    singletonKey: SWEEP_SINGLETON_KEY,
    everySeconds: input.sweepSeconds,
    run: () => withoutDetails("sweep", log, input.sweep),
    // One pass reads a few ids and sends a job per waiting Ticket.
    expireInSeconds: 5 * 60,
    pollingIntervalSeconds,
  });
}
