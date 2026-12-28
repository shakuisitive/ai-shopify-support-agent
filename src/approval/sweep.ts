import { and, asc, eq, isNull, lt, lte, min, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { actions } from "../db/schema";
import type { InboxAdapter } from "../inbox/adapter";
import { ticketsWithUnprocessedMessages } from "../inbox/hand-off";
import { isInboxConnected } from "../inbox/inbox-connection";
import { errorName } from "../shared/error-name";
import { moveAction } from "./actions";
import { finishTicket, handOverAfterUnsettledChange } from "./execute-run";
import type { ApprovalJobs } from "./jobs";
import { reconcileAction, reconcileAtOnce, type ReconcileDeps, type ReconcileResult } from "./reconcile";
import { ticketsAwaitingStaleRerun } from "./stale-rerun";

export interface SweepDeps extends ReconcileDeps {
  /** `kind` says which recorded Inbox a deferred reply waits for. */
  inbox: ReconcileDeps["inbox"] & Pick<InboxAdapter, "kind">;
  jobs: ApprovalJobs;
  /** `REPLY_DEFERRAL_HOURS`: when a reply deferred for a disconnected Inbox is sent again to fail. */
  replyDeferralHours: number;
  /** `EXECUTION_TIMEOUT_SECONDS`: how long after its claim an Action may stay `executing`. */
  executionTimeoutSeconds: number;
}

/**
 * How long the sweep waits after a check that couldn't read before checking that Action again. The
 * sweep runs every few seconds; without this, a Shopify or Gmail outage would be hit on every pass,
 * and a refund inside its key window resent on every pass.
 */
export const RECONCILE_REPEAT_SECONDS = 300;

const SWEEP = { by: "sweep" } as const;

/** The stored check repeated, and the field its time is read from, named against `ReconcileResult` so a rename there fails here. */
const REPEATED_OUTCOME = "couldnt_check" satisfies ReconcileResult["outcome"];
const CHECKED_AT = "checkedAt" satisfies keyof ReconcileResult;

/**
 * One pass of the periodic checks that keep work from being stranded by a lost job or a crash, in order:
 *
 * 1. An Action `executing` longer than `executionTimeoutSeconds` after its claim (a job cut off
 *    mid-call, a cancel whose job id or poll was lost) turns `unknown` and is reconciled at once.
 *    Confirmed: the Run goes on, so its waiting reply is sent by check 3 in this same pass (or, with
 *    nothing left, the Ticket is answered). Not confirmed: the waiting reply is withdrawn and the
 *    Ticket goes to the Operator with `action_failed`.
 * 2. An `unknown` Action whose last check couldn't read (or that was never checked) is reconciled
 *    again once `RECONCILE_REPEAT_SECONDS` have passed since that check (or since it turned unknown).
 *    A check that read and found nothing is never repeated. The Ticket is left where it is.
 * 3. `executeRun` is sent for every Run with an `approved` Action and none `executing`, on every
 *    pass: the web app sends no jobs, so this is how an approval reaches the executor; a lost send
 *    is picked up the same way. The claim keeps a duplicate job from making a second outside call.
 *    A Run whose reply was deferred for a disconnected Inbox is left out (its reply stays `approved`,
 *    never `executing`, so it is never counted stuck) until the Inbox is connected again, the
 *    customer wrote again, or `replyDeferralHours` have passed since its first deferral.
 * 4. `processTicket` is sent for every Ticket with a customer Message no Run has handled, oldest
 *    waiting first, then for every Ticket owed its fresh Run after a stale plan. The job queue keeps
 *    one job per Ticket, so a Ticket already queued is left as it is.
 *
 * A failure on one item is counted and left for the next pass; the log line has counts and error
 * names only, never an address, a subject or a Ticket's words.
 */
export async function sweep(deps: SweepDeps): Promise<void> {
  await settleStuckActions(deps);
  await recheckCouldntCheck(deps);
  await sendApprovedRuns(deps);
  await sendWaitingTickets(deps);
}

async function settleStuckActions(deps: SweepDeps): Promise<void> {
  const cutoff = new Date(deps.now().getTime() - deps.executionTimeoutSeconds * 1000);
  const stuck = await deps.db
    .select({ id: actions.id, runId: actions.runId, ticketId: actions.ticketId })
    .from(actions)
    .where(and(eq(actions.state, "executing"), lt(actions.claimedAt, cutoff)))
    .orderBy(asc(actions.claimedAt));
  await eachOf(deps, "settle", "stuck Actions", stuck, (action) =>
    deps.tracing.withTrace({ sessionId: action.ticketId, name: "sweep" }, (trace) => settleStuck(action, deps, trace?.traceId ?? null)),
  );
}

async function settleStuck(action: { id: string; runId: string; ticketId: string }, deps: SweepDeps, traceId: string | null): Promise<void> {
  const failureText = `The worker didn't finish this within ${deps.executionTimeoutSeconds} seconds of starting it; it may have happened`;
  const moved = await moveAction({ db: deps.db, actionId: action.id, from: "executing", to: "unknown", actor: SWEEP, now: deps.now(), changes: { failureText }, audit: { traceId } });
  if (!moved.moved) return;
  const run = { id: action.runId, ticketId: action.ticketId };
  if ((await reconcileAtOnce({ actionId: action.id, deps, traceId })).kind === "confirmed") {
    // A reply still waiting is sent by this pass's executeRun check; with none, the Run is done.
    await finishTicket({ db: deps.db, run, now: deps.now(), traceId, actor: SWEEP });
    return;
  }
  await handOverAfterUnsettledChange({ db: deps.db, run, now: deps.now(), traceId, actor: SWEEP });
}

async function recheckCouldntCheck(deps: SweepDeps): Promise<void> {
  const before = new Date(deps.now().getTime() - RECONCILE_REPEAT_SECONDS * 1000);
  const due = await deps.db
    .select({ id: actions.id })
    .from(actions)
    .where(
      and(
        eq(actions.state, "unknown"),
        or(
          and(isNull(actions.reconcileResult), lte(actions.stateChangedAt, before)),
          and(
            sql`${actions.reconcileResult}->>'outcome' = ${REPEATED_OUTCOME}`,
            sql`(${actions.reconcileResult}->>${CHECKED_AT})::timestamptz <= ${before.toISOString()}::timestamptz`,
          ),
        ),
      ),
    )
    .orderBy(asc(actions.stateChangedAt));
  await eachOf(deps, "check again", "unknown Actions", due, (action) => reconcileAction({ actionId: action.id, deps }));
}

async function sendApprovedRuns(deps: SweepDeps): Promise<void> {
  const running = alias(actions, "running");
  const runs = await deps.db
    .select({ runId: actions.runId, ticketId: actions.ticketId, deferredSince: min(actions.deferredSince) })
    .from(actions)
    .where(
      and(
        eq(actions.state, "approved"),
        notExists(
          deps.db
            .select({ id: running.id })
            .from(running)
            .where(and(eq(running.runId, actions.runId), eq(running.state, "executing"))),
        ),
      ),
    )
    .groupBy(actions.runId, actions.ticketId)
    .orderBy(asc(min(actions.stateChangedAt)));
  const due = await withoutWaitingReplies(deps, runs);
  await eachOf(deps, "send executeRun for", "approved Runs", due, ({ runId }) => deps.jobs.executeRun({ runId }));
}

/** The Runs without a deferred reply, and those whose deferred reply can go, be withdrawn or give up now. */
async function withoutWaitingReplies<T extends { ticketId: string; deferredSince: Date | null }>(deps: SweepDeps, runs: readonly T[]): Promise<T[]> {
  if (runs.every((run) => run.deferredSince === null)) return [...runs];
  if (await isInboxConnected(deps.db, deps.inbox.kind)) return [...runs];
  const giveUpBefore = deps.now().getTime() - deps.replyDeferralHours * 3_600_000;
  const customerWrote = new Set(await ticketsWithUnprocessedMessages({ db: deps.db }));
  return runs.filter(
    (run) => run.deferredSince === null || run.deferredSince.getTime() <= giveUpBefore || customerWrote.has(run.ticketId),
  );
}

async function sendWaitingTickets(deps: SweepDeps): Promise<void> {
  const withMessages = await ticketsWithUnprocessedMessages({ db: deps.db });
  const owedRerun = await ticketsAwaitingStaleRerun({ db: deps.db });
  const waiting = [...new Set([...withMessages, ...owedRerun])].map((ticketId) => ({ ticketId }));
  await eachOf(deps, "send processTicket for", "Tickets", waiting, ({ ticketId }) => deps.jobs.processTicket({ ticketId }));
}

/** Runs `work` on each item; a throw is counted and logged with the error's name only, and the item waits for the next pass. */
async function eachOf<T>(deps: SweepDeps, what: string, noun: string, items: readonly T[], work: (item: T) => Promise<unknown>): Promise<void> {
  let failed = 0;
  let lastError: unknown;
  for (const item of items) {
    try {
      await work(item);
    } catch (error) {
      failed += 1;
      lastError = error;
    }
  }
  if (failed > 0) {
    deps.log(`sweep: couldn't ${what} ${failed} of ${items.length} ${noun} (${errorName(lastError)}), next pass retries`);
  }
}
