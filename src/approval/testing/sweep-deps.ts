import type { Db } from "../../db/db";
import { localInboxAdapter } from "../../inbox/local-adapter";
import { untraced } from "../../ledger/tracing";
import { createFakeStore } from "../../store/fake";
import type { ApprovalJobs } from "../jobs";
import type { SweepDeps } from "../sweep";

/** A sweep pass's deps at `now` around the fake store and the local Inbox, for tests that only care what it sends. */
export function sweepDepsFor(input: { db: Db; jobs: ApprovalJobs; now: Date }): SweepDeps {
  return {
    db: input.db,
    store: createFakeStore({ now: input.now }),
    inbox: localInboxAdapter({ db: input.db, address: "support@demo-store.test", now: () => input.now }),
    jobs: input.jobs,
    now: () => input.now,
    tracing: untraced,
    bodyMaxChars: 8000,
    replyDeferralHours: 24,
    executionTimeoutSeconds: 300,
    log: () => {},
  };
}
