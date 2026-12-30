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
  /** Looks at a running cancel's Shopify job, not before `startAfter`; `attempt` counts the looks from 1. */
  pollCancel(input: { actionId: string; attempt: number; startAfter: Date }): Promise<void>;
}

/**
 * The web app's jobs: none are sent from it. A pg-boss send needs a started instance (the default
 * pool opens only in `start()`, and a send-only instance is a started one with no workers), which
 * would mean a second job-queue client in every web process. So approved Runs are left to the
 * worker's sweep, the one place `executeRun` is sent from for them, every `SWEEP_SECONDS` (5 in dev).
 */
export const leftToTheSweep: ApprovalJobs = {
  executeRun: async () => {},
  processTicket: async () => {},
  pollCancel: async () => {},
};
