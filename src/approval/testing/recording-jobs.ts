import type { ApprovalJobs } from "../jobs";

export type SentJob = { name: "executeRun"; runId: string };

/** A job port that records every send, or refuses every send when `failing`, as a lost send would. */
export function recordingJobs(options: { failing?: boolean } = {}): { jobs: ApprovalJobs; sent: SentJob[] } {
  const sent: SentJob[] = [];
  const jobs: ApprovalJobs = {
    executeRun: async ({ runId }) => {
      if (options.failing) throw new Error("the job queue is unreachable");
      sent.push({ name: "executeRun", runId });
    },
  };
  return { jobs, sent };
}
