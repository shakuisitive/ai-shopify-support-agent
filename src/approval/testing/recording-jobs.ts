import type { ApprovalJobs } from "../jobs";

export type SentJob =
  | { name: "executeRun"; runId: string }
  | { name: "processTicket"; ticketId: string; startAfter: Date | null }
  | { name: "pollCancel"; actionId: string; attempt: number; startAfter: Date };

/** A job port that records every send, or refuses every send when `failing`, as a lost send would. */
export function recordingJobs(options: { failing?: boolean } = {}): { jobs: ApprovalJobs; sent: SentJob[] } {
  const sent: SentJob[] = [];
  const refuseWhenFailing = () => {
    if (options.failing) throw new Error("the job queue is unreachable");
  };
  const jobs: ApprovalJobs = {
    executeRun: async ({ runId }) => {
      refuseWhenFailing();
      sent.push({ name: "executeRun", runId });
    },
    processTicket: async ({ ticketId, startAfter }) => {
      refuseWhenFailing();
      sent.push({ name: "processTicket", ticketId, startAfter: startAfter ?? null });
    },
    pollCancel: async ({ actionId, attempt, startAfter }) => {
      refuseWhenFailing();
      sent.push({ name: "pollCancel", actionId, attempt, startAfter });
    },
  };
  return { jobs, sent };
}
