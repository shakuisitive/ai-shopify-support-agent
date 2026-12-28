import type { Db } from "../db/db";
import type { Tracing } from "../ledger/tracing";
import { errorName } from "../shared/error-name";
import type { StoreWrites } from "../store/writes";
import { getAction, moveAction, type Action } from "./actions";
import { nextCancelLook } from "./cancel-looks";
import { handOverAfterUnsettledChange } from "./execute-run";
import type { ApprovalJobs } from "./jobs";
import { reconcileAtOnce, type ReconcileDeps } from "./reconcile";

export interface PollCancelDeps {
  db: Db;
  /** The job look, and reconcile's read of the order once the cancel turns `unknown`. */
  store: Pick<StoreWrites, "pollJob"> & ReconcileDeps["store"];
  inbox: ReconcileDeps["inbox"];
  /** `INBOX_BODY_MAX_CHARS`, for reconcile. */
  bodyMaxChars: number;
  /** Sends the next look, and `executeRun` for the reply once the cancel is done. */
  jobs: Pick<ApprovalJobs, "pollCancel" | "executeRun">;
  now: () => Date;
  tracing: Pick<Tracing, "withTrace">;
  /** `CANCEL_POLL_MAX_SECONDS`: how long after its claim a cancel may run before it is `unknown`. */
  cancelPollMaxSeconds: number;
  log: (line: string) => void;
}

export type PollCancelOutcome =
  | { kind: "unknown_action" }
  /** Not a cancel that is `executing` with a job id: settled already, or left to the sweep. */
  | { kind: "not_running" }
  /** Shopify said done: the cancel `succeeded` and `executeRun` was sent for the reply. */
  | { kind: "succeeded" }
  /** Not done yet: the next look was sent. */
  | { kind: "waiting" }
  /** Not done within `CANCEL_POLL_MAX_SECONDS`, but the order reads cancelled: reconcile confirmed it and `executeRun` was sent. */
  | { kind: "reconciled" }
  /** Not done within `CANCEL_POLL_MAX_SECONDS` and not confirmed: the cancel is `unknown` and the Ticket went to the Operator. */
  | { kind: "timed_out" };

const EXECUTOR = { by: "executor" } as const;

/**
 * One look at a running cancel's Shopify job (its id is the Action's `outside_ref`). Done → the
 * cancel `succeeded` and `executeRun` is sent, which sends the reply. Not done, or the look couldn't
 * reach Shopify → the next look is sent with a longer wait (see `nextCancelLook`) while the Action
 * stays `executing`. Still not done once `cancelPollMaxSeconds` have passed since the claim → the
 * cancel is `unknown` and reconcile reads the order at once: cancelled → `succeeded` and `executeRun`
 * is sent for the reply, as when done; otherwise its reply is superseded and the Ticket goes to the
 * Operator with `action_failed`.
 *
 * Runs in a trace in the Ticket's session; the audit entries it writes carry the trace id. A lost
 * send is only logged: a cancel left `executing` is surfaced by the sweep, an approved reply is sent
 * by it.
 */
export async function pollCancel(input: { actionId: string; attempt: number; deps: PollCancelDeps }): Promise<PollCancelOutcome> {
  const { deps } = input;
  const action = await getAction({ db: deps.db, actionId: input.actionId });
  if (!action) return { kind: "unknown_action" };
  const { value } = await deps.tracing.withTrace({ sessionId: action.ticketId, name: "poll-cancel" }, (trace) =>
    look(action, input.attempt, deps, trace?.traceId ?? null),
  );
  return value;
}

async function look(action: Action, attempt: number, deps: PollCancelDeps, traceId: string | null): Promise<PollCancelOutcome> {
  const jobId = action.outsideRef;
  if (action.kind !== "cancel_order" || action.state !== "executing" || jobId === null || action.claimedAt === null) {
    return { kind: "not_running" };
  }
  const move = (to: "succeeded" | "unknown", failureText?: string) =>
    moveAction({ db: deps.db, actionId: action.id, from: "executing", to, actor: EXECUTOR, now: deps.now(), changes: failureText ? { failureText } : undefined, audit: { traceId } });

  const job = await deps.store.pollJob(jobId).catch((error: unknown) => {
    deps.log(`pollCancel: couldn't look at the cancel job for Action ${action.id} (${errorName(error)}), looking again`);
    return { done: false };
  });

  if (job.done) {
    if (!(await move("succeeded")).moved) return { kind: "not_running" };
    await sendExecuteRun(action, deps);
    return { kind: "succeeded" };
  }

  const deadline = new Date(action.claimedAt.getTime() + deps.cancelPollMaxSeconds * 1000);
  if (deps.now() >= deadline) {
    const said = `Shopify didn't say the cancel was done within ${deps.cancelPollMaxSeconds} seconds; it may still happen`;
    if (!(await move("unknown", said)).moved) return { kind: "not_running" };
    if ((await reconcileAtOnce({ actionId: action.id, deps, traceId })).kind === "confirmed") {
      await sendExecuteRun(action, deps);
      return { kind: "reconciled" };
    }
    await handOverAfterUnsettledChange({ db: deps.db, run: { id: action.runId, ticketId: action.ticketId }, now: deps.now(), traceId });
    return { kind: "timed_out" };
  }

  const next = nextCancelLook({ attempt: attempt + 1, now: deps.now(), deadline });
  await deps.jobs.pollCancel({ actionId: action.id, ...next }).catch((error: unknown) => {
    deps.log(`pollCancel: couldn't send the next look for Action ${action.id} (${errorName(error)}), the sweep will surface it`);
  });
  return { kind: "waiting" };
}

/** Sends `executeRun` for a cancel that succeeded, which sends its reply. A lost send is only logged: the sweep sends it. */
async function sendExecuteRun(action: Action, deps: PollCancelDeps): Promise<void> {
  await deps.jobs.executeRun({ runId: action.runId }).catch((error: unknown) => {
    deps.log(`pollCancel: couldn't send executeRun for Run ${action.runId} (${errorName(error)}), the sweep will`);
  });
}
