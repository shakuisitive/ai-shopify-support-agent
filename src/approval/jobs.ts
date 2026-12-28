/**
 * The jobs Approval and execution starts, always after the transaction that made them due has
 * committed. The worker sends them through pg-boss; tests record them. A lost send is harmless:
 * the sweep finds the work again.
 */
export interface ApprovalJobs {
  /** Runs a Run's `approved` Actions. */
  executeRun(input: { runId: string }): Promise<void>;
  /** Runs the agent on a Ticket's new customer Messages, at once or not before `startAfter`. */
  processTicket(input: { ticketId: string; startAfter?: Date }): Promise<void>;
}

/**
 * The web app's jobs: none are sent from it. A pg-boss send needs a started instance (its queue
 * cache and pool open only in `start()`), which would mean a second job-queue client in every web
 * process. So the worker's sweep finds approved Runs and sends `executeRun` itself, every
 * `SWEEP_SECONDS` (5 in dev).
 */
export const leftToTheSweep: ApprovalJobs = {
  executeRun: async () => {},
  processTicket: async () => {},
};
