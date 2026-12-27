/**
 * The jobs Approval and execution starts, always after the transaction that made them due has
 * committed. The worker sends them through pg-boss; tests record them. A lost send is harmless:
 * the sweep finds the work again.
 */
export interface ApprovalJobs {
  /** Runs a Run's `approved` Actions. */
  executeRun(input: { runId: string }): Promise<void>;
}
