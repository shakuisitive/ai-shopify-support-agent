import type { Db } from "../db/db";
import { ticketsWithUnprocessedMessages } from "../inbox/hand-off";
import { errorName } from "../shared/error-name";
import type { ApprovalJobs } from "./jobs";
import { ticketsAwaitingStaleRerun } from "./stale-rerun";

export interface SweepDeps {
  db: Db;
  jobs: ApprovalJobs;
  /** Receives counts only: never an address, a subject or a Ticket's words. */
  log: (line: string) => void;
}

/**
 * One pass of the periodic checks that keep work from being stranded by a lost job or a crash.
 *
 * Sends `processTicket` for every Ticket with a customer Message no Run has handled, oldest waiting
 * first, then for every Ticket whose plan went stale and is owed its fresh Run. The job queue keeps
 * one job per Ticket, so a Ticket already queued is left as it is; a Ticket whose job was lost is
 * picked up here. A failed send is counted and left for the next pass.
 */
export async function sweep(deps: SweepDeps): Promise<void> {
  const withMessages = await ticketsWithUnprocessedMessages({ db: deps.db });
  const owedRerun = await ticketsAwaitingStaleRerun({ db: deps.db });
  const waiting = [...new Set([...withMessages, ...owedRerun])];
  let failed = 0;
  let lastError: unknown;
  for (const ticketId of waiting) {
    try {
      await deps.jobs.processTicket({ ticketId });
    } catch (error) {
      failed += 1;
      lastError = error;
    }
  }
  if (failed > 0) {
    deps.log(`sweep: couldn't send processTicket for ${failed} of ${waiting.length} Tickets (${errorName(lastError)}), next pass retries`);
  }
}
