import type { PgBoss } from "pg-boss";
import type { ApprovalJobs } from "../approval/jobs";
import { errorName } from "../shared/error-name";
import { startRepeatingJob } from "./repeating-job";

export const PROCESS_TICKET_QUEUE = "process-ticket";
export const EXECUTE_RUN_QUEUE = "execute-run";
export const SWEEP_QUEUE = "approval-sweep";
/** The one key every sweep pass carries, so the queue's policy counts them as one chain. */
export const SWEEP_SINGLETON_KEY = "sweep";

/** Tickets the worker runs side by side. Each is a few model calls, mostly waiting on the network. */
const PROCESS_TICKET_CONCURRENCY = 2;

/**
 * Creates the queues the approval jobs are sent to, so a send never fails for want of its queue.
 *
 * `processTicket` is `stately` with the Ticket id as its singleton key: one job queued and one
 * running per Ticket, so a second send while one is queued returns null and two Runs never overlap
 * on a Ticket. It is never retried: the job looks again for the work on its next send, and the sweep
 * sends it again while Messages wait.
 *
 * `executeRun` jobs wait in their queue until the worker runs the executor.
 */
export async function createApprovalQueues(boss: PgBoss): Promise<void> {
  await boss.createQueue(PROCESS_TICKET_QUEUE, {
    policy: "stately",
    retryLimit: 0,
    heartbeatSeconds: 30,
    // A Run is a few model calls and Store reads, each with its own timeout; this is far past them.
    expireInSeconds: 15 * 60,
  });
  await boss.createQueue(EXECUTE_RUN_QUEUE, { policy: "standard" });
}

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
  if (typeof data !== "object" || data === null) return null;
  const { ticketId } = data as { ticketId?: unknown };
  return typeof ticketId === "string" ? ticketId : null;
}

/**
 * Works the `processTicket` queue and starts the sweep's chain, one pass every `sweepSeconds` (see
 * `startRepeatingJob`). Call `createApprovalQueues` first. Returns a function that stops the sweep's
 * requeue check.
 */
export async function startApprovalWorkers(input: {
  boss: PgBoss;
  /** Runs `processTicket` for one Ticket. A throw fails the job, which isn't retried. */
  processTicket: (ticketId: string) => Promise<void>;
  /** One sweep pass. */
  sweep: () => Promise<void>;
  /** `SWEEP_SECONDS`. */
  sweepSeconds: number;
  log: (line: string) => void;
  /** How often the worker looks for due jobs. pg-boss's default is 2 seconds. */
  pollingIntervalSeconds?: number;
  requeueCheckSeconds?: number;
}): Promise<{ stop: () => void }> {
  const { boss, log } = input;
  const pollingIntervalSeconds = input.pollingIntervalSeconds ?? 2;

  await boss.work(PROCESS_TICKET_QUEUE, { pollingIntervalSeconds, localConcurrency: PROCESS_TICKET_CONCURRENCY }, async ([job]) => {
    const ticketId = ticketIdOf(job?.data);
    if (ticketId === null) {
      log("processTicket: a job with no Ticket id, completed without running");
      return;
    }
    try {
      await input.processTicket(ticketId);
    } catch (error) {
      log(`processTicket: failed for Ticket ${ticketId} (${errorName(error)})`);
      // pg-boss stores a failed job's error, so this one carries nothing from the original.
      // eslint-disable-next-line preserve-caught-error -- the original's message may quote a customer's words
      throw new Error("processTicket failed");
    }
  });

  return startRepeatingJob({
    boss,
    queue: SWEEP_QUEUE,
    singletonKey: SWEEP_SINGLETON_KEY,
    everySeconds: input.sweepSeconds,
    run: async () => {
      try {
        await input.sweep();
      } catch (error) {
        log(`sweep: failed (${errorName(error)})`);
        // eslint-disable-next-line preserve-caught-error -- the original's message may quote query values
        throw new Error("sweep failed");
      }
    },
    // One pass reads a few ids and sends a job per waiting Ticket.
    expireInSeconds: 5 * 60,
    pollingIntervalSeconds,
    requeueCheckSeconds: input.requeueCheckSeconds,
  });
}
