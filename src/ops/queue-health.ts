import { oldestAwaitingApproval, unknownActionCount } from "../approval/queue-actions";
import type { Env } from "../config/env";
import type { Db } from "../db/db";
import { inboxStatus, type InboxStatus } from "../inbox/inbox-status";
import { needsOperatorByReason, queueCounts } from "../inbox/queries";
import type { StatusReasonCode } from "../inbox/status";
import { spendCapStatus, type SpendCapStatus } from "../ledger/spend";

/** What is waiting right now, read from live state: never the cohort, so the same whatever range a page shows. */
export interface QueueHealth {
  /** Tickets in the Awaiting approval queue. */
  awaitingApproval: number;
  /** Tickets in the Needs you queue. */
  needsYou: number;
  /** The Needs you Tickets by why they're there, most first; adds up to `needsYou`. */
  needsYouByReason: { code: StatusReasonCode; count: number }[];
  /** Actions whose outcome isn't known: changes that may or may not have happened. */
  unknownActions: number;
  /** When the longest-waiting plan was made; null when no plan waits. */
  oldestWaitingSince: Date | null;
  inbox: InboxStatus["kind"];
  /** All-time model spend against `MODEL_SPEND_CAP_USD`. */
  spend: SpendCapStatus;
}

/**
 * The live queue health: the queue counts, why Tickets need the Operator, unclear Actions, the
 * oldest plan waiting, whether the Inbox can be read, and all-time spend against the cap. Each part
 * is the owning module's own read.
 */
export async function queueHealth(input: {
  db: Db;
  /** `MODEL_SPEND_CAP_USD` in micro-dollars; null when there is no cap. */
  capMicros: number | null;
  inboxSettings: Pick<Env, "INBOX_ADAPTER" | "INBOX_TOKEN_KEY">;
}): Promise<QueueHealth> {
  const { db } = input;
  const [counts, needsYouByReason, unknownActions, oldestWaitingSince, inbox, spend] = await Promise.all([
    queueCounts({ db }),
    needsOperatorByReason({ db }),
    unknownActionCount({ db }),
    oldestAwaitingApproval({ db }),
    inboxStatus({ db, settings: input.inboxSettings }),
    spendCapStatus({ db, capMicros: input.capMicros }),
  ]);
  return {
    awaitingApproval: counts.awaiting_approval,
    needsYou: counts.needs_operator,
    needsYouByReason,
    unknownActions,
    oldestWaitingSince,
    inbox: inbox.kind,
    spend,
  };
}
