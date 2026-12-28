import { and, asc, eq, gt, isNull, max, or } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, auditEntries, messages } from "../db/schema";
import type { InboxAdapter } from "../inbox/adapter";
import { isInboxConnected } from "../inbox/inbox-connection";
import { replyArguments } from "../inbox/send";
import { transitionTicketStatus } from "../inbox/status";
import { looksLikeUuid } from "../inbox/ticket-id";
import { getRun, type StoredRun } from "../ledger/runs";
import type { Tracing } from "../ledger/tracing";
import { errorName } from "../shared/error-name";
import type { PolicyConfig } from "../store/policy/config";
import type { Snapshot, Store } from "../store/snapshot";
import type { CancelOrderPayload, RefundOrderPayload, StoreWrites, UpdateShippingAddressPayload } from "../store/writes";
import { moveAction, recordCancelJob, type Action, type ActionChanges } from "./actions";
import { nextCancelLook } from "./cancel-looks";
import { freshness } from "./freshness";
import { latestTries } from "./latest-tries";
import type { ApprovalJobs } from "./jobs";
import { reconcileAtOnce, type ReconcileDeps } from "./reconcile";
import { replyText, storeSentReply } from "./sent-reply";
import { outcomeOfWriteError, type WriteOutcome } from "./write-errors";

export interface ExecuteRunDeps {
  db: Db;
  /** The writes, and reconcile's reads for a write that may have happened. */
  store: Pick<Store, "buildSnapshot"> & Pick<StoreWrites, "createRefund" | "startCancel" | "updateShippingAddress"> & ReconcileDeps["store"];
  /** `kind` says which recorded Inbox must be connected for the reply to go. */
  inbox: Pick<InboxAdapter, "send" | "kind"> & ReconcileDeps["inbox"];
  /** Sends the fresh Run after a stale plan, and the first look at a started cancel. */
  jobs: Pick<ApprovalJobs, "processTicket" | "pollCancel">;
  now: () => Date;
  /** `STORE_TIMEZONE`: the calendar the refund window is counted on. */
  timeZone: string;
  policyConfig: Pick<PolicyConfig, "refundWindowDays">;
  tracing: Pick<Tracing, "withTrace">;
  /** `INBOX_BODY_MAX_CHARS`, for storing the sent reply as a Message. */
  bodyMaxChars: number;
  /** `REPLY_DEFERRAL_HOURS`: how long an approved reply waits for a disconnected Inbox before it fails. */
  replyDeferralHours: number;
  log: (line: string) => void;
}

export type ExecuteRunOutcome =
  | { kind: "unknown_run" }
  /** Nothing of the Run is `approved`: it already ran, or was never approved. */
  | { kind: "nothing_approved" }
  /** One of the Run's Actions is `executing` (another job has it, or one was cut off): left to that job or the sweep. */
  | { kind: "in_progress" }
  /** Shopify took the cancel as a job: the cancel poll looks at it and sends `executeRun` again for the reply. */
  | { kind: "cancel_started" }
  /** The order changed since the Run's Snapshot (or the refund window closed): nothing ran. */
  | { kind: "stale" }
  /** The order couldn't be re-read for the freshness check: nothing ran, the Actions failed. */
  | { kind: "order_unreadable" }
  /** The reply waits, still `approved`, for the Inbox to reconnect; the sweep sends the Run again then, or at the limit. */
  | { kind: "deferred" }
  | { kind: "ran" };

const EXECUTOR = { by: "executor" } as const;

/** One of the executor's Action moves, its audit entry carrying the job's trace id. */
type Move = (
  action: Action,
  from: "approved" | "executing",
  to: "executing" | "succeeded" | "superseded" | "stale" | "failed" | "unknown",
  changes?: ActionChanges,
) => Promise<{ moved: boolean }>;

/**
 * Runs a Run's `approved` Actions: the change first, then the reply only once the change has
 * succeeded (a reply-only Run sends at once). Each Action is claimed (`approved` → `executing`) in
 * its own transaction before its outside call, so of two jobs on one Run only one makes each call.
 * The change's stored payload is sent as stored; the reply is the Operator's edit when there is
 * one, else the draft, and is stored as an outbound Message with Gmail's time. A newer customer
 * Message than the Run's withdraws the reply before its claim. When every Action has succeeded, the
 * Ticket moves `executing` → `answered`, unless it has moved on.
 *
 * A cancel is a Shopify job: once started, its job id is kept, the Action stays `executing` and the
 * job stops; the cancel poll (`pollCancel`) settles it and sends `executeRun` again for the reply.
 *
 * While the Inbox is disconnected the reply is deferred before its claim: it stays `approved`, the
 * first deferral's time is kept in `deferred_since`, the Ticket stays `executing`, and nothing is
 * written to the trail. The sweep sends the Run again once the Inbox is reconnected (or the customer
 * wrote again, which withdraws the reply); after `replyDeferralHours` the reply fails with
 * `inbox_disconnected` and the Ticket goes to the Operator, who can retry it. A Run with only its
 * reply left doesn't re-read the order while the reply waits; it does before the reply is sent.
 *
 * Before anything of an Approval Run with a Snapshot runs, the order is re-read and checked against
 * it (see `checkFreshness`): a plan approved on facts that have since changed never runs.
 *
 * A write that goes wrong after its claim ends its Action `failed` (provably not done) or `unknown`
 * (maybe done), with what Shopify or Gmail said kept for the Operator and never logged; see
 * `outcomeOfWriteError`. A failed or unknown change supersedes its reply, so nothing reaches the
 * customer, and any failed or unknown Action hands the Ticket to the Operator (`needs_operator` with
 * `action_failed`), again unless it has moved on.
 *
 * The job runs in a trace in the Ticket's session, and every audit entry it writes carries the
 * trace id. A job cut off mid-call leaves its Action `executing`: a retried job then finds it
 * there and exits, and the sweep surfaces it. The change's payload is parsed from the stored text
 * and handed on untouched, so it serialises back to exactly the stored bytes.
 */
export async function executeRun(input: { runId: string; deps: ExecuteRunDeps }): Promise<ExecuteRunOutcome> {
  const { runId, deps } = input;
  if (!looksLikeUuid(runId)) return { kind: "unknown_run" };
  const run = await getRun({ db: deps.db, runId });
  if (!run) return { kind: "unknown_run" };
  const { value } = await deps.tracing.withTrace({ sessionId: run.ticketId, name: "execute-run" }, (trace) =>
    runPlan(run, deps, trace?.traceId ?? null),
  );
  return value;
}

async function runPlan(run: StoredRun, deps: ExecuteRunDeps, traceId: string | null): Promise<ExecuteRunOutcome> {
  const { db } = deps;
  const load = () => db.select().from(actions).where(eq(actions.runId, run.id)).orderBy(asc(actions.seq));
  const move: Move = (action, from, to, changes) =>
    moveAction({ db, actionId: action.id, from, to, actor: EXECUTOR, now: deps.now(), changes, audit: { traceId } });

  const planned = await load();
  if (planned.some((a) => a.state === "executing")) return { kind: "in_progress" };
  if (!planned.some((a) => a.state === "approved")) return { kind: "nothing_approved" };
  const waitingReply = planned.find((a) => a.kind === "send_reply" && a.state === "approved");
  const onlyReplyLeft =
    waitingReply !== undefined &&
    planned.every((a) => a === waitingReply || (a.kind === "send_reply" ? a.state !== "approved" : a.state === "succeeded"));
  if (onlyReplyLeft && !(await inboxCanSend(deps))) {
    const held = await holdBackReply(run, waitingReply, deps, move);
    if (held === "deferred") return { kind: "deferred" };
    if (held !== null) {
      await finishTicket({ db, run, now: deps.now(), traceId });
      return { kind: "ran" };
    }
    // The Inbox came back since the look above: the reply goes the usual way, order re-check first.
  }
  if (run.snapshot !== null && (await needsFreshnessCheck(db, run, planned))) {
    const stopped = await checkFreshness({ ...run, snapshot: run.snapshot }, planned, deps, traceId);
    if (stopped) return stopped;
  }

  const changes = planned.filter((a) => a.kind !== "send_reply");
  for (const change of changes) {
    if (change.state !== "approved") continue;
    if (!(await move(change, "approved", "executing")).moved) return { kind: "in_progress" };
    // Read before the outside call: a payload that can't be read was provably never sent.
    const call = changeCall(change, deps.store);
    if (!call) {
      await endInFailure(change, { state: "failed", failureText: "The stored change couldn't be read, so it was not sent" }, move);
      break;
    }
    const result = await call().then(
      (done) => ({ ok: true as const, done }),
      (error: unknown) => ({ ok: false as const, outcome: outcomeOfWriteError({ from: "thrown", error }) }),
    );
    if (!result.ok) {
      await endInFailure(change, result.outcome, move);
      // A change reconcile confirms at once goes on as if Shopify had answered: its reply still waits.
      if (result.outcome.state === "unknown" && (await reconcileNow(change, deps, traceId))) continue;
      break;
    }
    if ("cancelJobId" in result.done) {
      await awaitCancel(change, result.done.cancelJobId, deps);
      return { kind: "cancel_started" };
    }
    const { outsideRef } = result.done;
    await move(change, "executing", "succeeded", outsideRef ? { outsideRef } : undefined);
  }

  // The reply only follows a change that succeeded. After a failed or unknown change it is superseded,
  // so no reply goes out on a change that didn't happen or may not have.
  const changeStates = (await load()).filter((a) => a.kind !== "send_reply").map((a) => a.state);
  if (changeStates.some(endedUnsettled)) {
    await handOverAfterUnsettledChange({ db, run, now: deps.now(), traceId });
    return { kind: "ran" };
  }
  const reply = planned.find((a) => a.kind === "send_reply" && a.state === "approved");
  if (reply && changeStates.every((state) => state === "succeeded")) {
    const held = await holdBackReply(run, reply, deps, move);
    if (held === "deferred") return { kind: "deferred" };
    if (held === null) {
      if (!(await move(reply, "approved", "executing")).moved) return { kind: "in_progress" };
      await sendReply(run, reply, deps, move, traceId);
    }
  }

  await finishTicket({ db, run, now: deps.now(), traceId });
  return { kind: "ran" };
}

type FinishInput = {
  db: Db;
  run: Pick<StoredRun, "id" | "ticketId">;
  now: Date;
  traceId: string | null;
  /** Who makes the moves: the executor (and the cancel poll), or the sweep after an Action it found stuck. */
  actor?: { by: "executor" | "sweep" };
};

/**
 * After a Run's change ended `failed` or `unknown` (in the executor, or in the cancel poll): the
 * waiting reply is superseded, so nothing reaches the customer about a change that didn't happen or
 * may not have, and the Ticket goes to the Operator.
 */
export async function handOverAfterUnsettledChange(input: FinishInput): Promise<void> {
  const { db, run, now, traceId, actor = EXECUTOR } = input;
  const waiting = await db
    .select()
    .from(actions)
    .where(and(eq(actions.runId, run.id), eq(actions.kind, "send_reply"), eq(actions.state, "approved")));
  for (const reply of waiting) {
    await moveAction({
      db,
      actionId: reply.id,
      from: "approved",
      to: "superseded",
      actor,
      now,
      changes: { withdrawnBecause: "change_did_not_succeed" },
      audit: { traceId },
    });
  }
  await finishTicket(input);
}

/**
 * All of the Run's Actions succeeded (a retried reply counts by its retry) → the Ticket is answered; any failed or unknown → it goes to the
 * Operator. Either move is stale when the Ticket moved on (a new Message): its status is then left as it is.
 */
export async function finishTicket(input: FinishInput): Promise<void> {
  const { db, run, now, traceId, actor = EXECUTOR } = input;
  const runActions = await db
    .select({ id: actions.id, state: actions.state, retryOfActionId: actions.retryOfActionId })
    .from(actions)
    .where(eq(actions.runId, run.id));
  const finished = latestTries(runActions);
  const ticketMove = { db, ticketId: run.ticketId, from: "executing", actor, now, traceId } as const;
  if (finished.every((a) => a.state === "succeeded")) {
    await transitionTicketStatus({ ...ticketMove, to: "answered" });
  } else if (finished.some((a) => endedUnsettled(a.state))) {
    await transitionTicketStatus({ ...ticketMove, to: "needs_operator", reasonCode: "action_failed" });
  }
}

/**
 * Only a plan that waited for an Operator can have aged facts: an Approval Run, or an Auto Run held
 * for approval behind an earlier failure (an Auto Run that went straight out has facts seconds old).
 * (Only one with a Snapshot has facts to check: the caller sees to that.) Once any Action has been claimed, the Run's own change
 * may already be in the order, so a retried job, or a Retry send, never checks again.
 */
async function needsFreshnessCheck(db: Db, run: StoredRun, planned: readonly Action[]): Promise<boolean> {
  if (planned.some((a) => a.claimedAt !== null)) return false;
  if (run.route === "approval") return true;
  const [waited] = await db
    .select({ id: auditEntries.id })
    .from(auditEntries)
    .where(and(eq(auditEntries.runId, run.id), eq(auditEntries.kind, "action_state"), eq(auditEntries.toState, "awaiting_approval")))
    .limit(1);
  return waited !== undefined;
}

/**
 * Re-reads the order and checks the plan against it with `freshness`. When it no longer fits,
 * every `approved` Action goes `stale` with what changed, and nothing outside is called. The first
 * time for a Message the Ticket goes back to `processing` and `processTicket` is sent, so the agent
 * plans again on the new facts; a re-run that goes stale too hands the Ticket to the Operator
 * (`order_changed`), so a flapping order can't loop. An order that can't be re-read fails the
 * Actions as the store unavailable and hands the Ticket over (`action_failed`). Returns null when the
 * plan may run; the Ticket's status is left alone if it has moved on.
 */
async function checkFreshness(
  run: StoredRun & { snapshot: Snapshot },
  planned: readonly Action[],
  deps: ExecuteRunDeps,
  traceId: string | null,
): Promise<ExecuteRunOutcome | null> {
  const { snapshot } = run;
  const approved = planned.filter((a) => a.state === "approved");
  const ticketMove = { ticketId: run.ticketId, from: "executing", actor: EXECUTOR, now: deps.now(), traceId } as const;
  const current = await deps.store.buildSnapshot(snapshot.orderId).catch((error: unknown) => {
    deps.log(`executeRun: couldn't re-read the order for Run ${run.id} (${errorName(error)})`);
    return { unreadable: error };
  });

  if ("unreadable" in current) {
    // Nothing was written, so whatever Shopify said, the Actions provably didn't run.
    const { failureText } = outcomeOfWriteError({ from: "thrown", error: current.unreadable });
    await deps.db.transaction(async (tx) => {
      for (const action of approved) {
        await moveAction({ db: tx, actionId: action.id, from: "approved", to: "failed", actor: EXECUTOR, now: deps.now(), changes: { failureReasonCode: "store_unavailable", failureText }, audit: { traceId } });
      }
      await transitionTicketStatus({ db: tx, ...ticketMove, to: "needs_operator", reasonCode: "action_failed" });
    });
    return { kind: "order_unreadable" };
  }

  const checked = freshness({
    snapshot,
    current,
    actions: planned,
    answersOrderStatus: run.intents.includes("order_status"),
    now: deps.now(),
    timeZone: deps.timeZone,
    policyConfig: deps.policyConfig,
  });
  if (checked.fresh) return null;

  const isRerun = run.rerunOfRunId !== null;
  const ticketMoved = await deps.db.transaction(async (tx) => {
    let withdrawn = 0;
    for (const action of approved) {
      const { moved } = await moveAction({
        db: tx,
        actionId: action.id,
        from: "approved",
        to: "stale",
        actor: EXECUTOR,
        now: deps.now(),
        changes: { changedFields: checked.changedFields, withdrawnBecause: checked.withdrawnBecause },
        audit: { traceId },
      });
      if (moved) withdrawn += 1;
    }
    // Another job got there first: the Ticket is its to move.
    if (withdrawn === 0) return false;
    const moved = isRerun
      ? await transitionTicketStatus({ db: tx, ...ticketMove, to: "needs_operator", reasonCode: "order_changed" })
      : await transitionTicketStatus({ db: tx, ...ticketMove, to: "processing" });
    return moved.changed;
  });
  if (ticketMoved && !isRerun) {
    // A lost send is only logged: the sweep sends it for a Ticket whose latest plan went stale.
    await deps.jobs.processTicket({ ticketId: run.ticketId }).catch((error: unknown) => {
      deps.log(`executeRun: couldn't send processTicket for Ticket ${run.ticketId} (${errorName(error)}), the sweep will`);
    });
  }
  return { kind: "stale" };
}

/** A write that went wrong: the Action failed, or may or may not have happened. */
const endedUnsettled = (state: Action["state"]) => state === "failed" || state === "unknown";

/** Ends a claimed Action whose write went wrong, keeping the outside side's words for the Operator (never logged). */
async function endInFailure(action: Action, outcome: WriteOutcome, move: Move): Promise<void> {
  const { state, failureReasonCode, failureText } = outcome;
  await move(action, "executing", state, { failureText, ...(failureReasonCode ? { failureReasonCode } : {}) });
}

/** Reconciles an Action that just turned `unknown`, in the job's trace, and says whether it is now confirmed `succeeded`. */
async function reconcileNow(action: Action, deps: ExecuteRunDeps, traceId: string | null): Promise<boolean> {
  const reconciled = await reconcileAtOnce({ actionId: action.id, deps, traceId });
  return reconciled.kind === "confirmed";
}

/** What a change's outside call gave back: the outside reference (the refund id) if any, or a started cancel's job id. */
type ChangeDone = { outsideRef?: string } | { cancelJobId: string };

/**
 * The outside call that sends the change's stored payload as stored, or null when the payload can't
 * be read (or isn't a change): then nothing is sent.
 */
function changeCall(change: Action, store: ExecuteRunDeps["store"]): (() => Promise<ChangeDone>) | null {
  let payload: unknown;
  try {
    payload = JSON.parse(change.payload);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null || (payload as { kind?: unknown }).kind !== change.kind) return null;
  switch (change.kind) {
    case "refund_order":
      return async () => ({ outsideRef: (await store.createRefund(payload as RefundOrderPayload)).refundId });
    case "update_shipping_address":
      return async () => (await store.updateShippingAddress(payload as UpdateShippingAddressPayload), {});
    case "cancel_order":
      return async () => ({ cancelJobId: await store.startCancel(payload as CancelOrderPayload) });
    default:
      return null;
  }
}

/**
 * Shopify runs a cancel as a job: the Action keeps its job id and stays `executing`, and the cancel
 * poll's first look is sent. A lost send is only logged: the sweep turns a cancel left `executing`
 * too long `unknown`, and reconcile reads the order.
 */
async function awaitCancel(cancel: Action, jobId: string, deps: ExecuteRunDeps): Promise<void> {
  // Not recorded only when the cancel isn't the claimed one any more: its job is no longer ours to watch.
  if (!(await recordCancelJob({ db: deps.db, actionId: cancel.id, jobId }))) {
    deps.log(`executeRun: the cancel job for Action ${cancel.id} couldn't be kept, the sweep will surface it`);
    return;
  }
  const look = nextCancelLook({ attempt: 1, now: deps.now() });
  await deps.jobs.pollCancel({ actionId: cancel.id, ...look }).catch((error: unknown) => {
    deps.log(`executeRun: couldn't send the cancel poll for Action ${cancel.id} (${errorName(error)}), the sweep will surface it`);
  });
}

const inboxCanSend = (deps: ExecuteRunDeps) => isInboxConnected(deps.db, deps.inbox.kind);

/**
 * Before the reply's claim: withdrawn when the customer wrote since the Run read the Ticket; else,
 * while the Inbox can't send, deferred (its first deferral's time kept, no trail entry) until
 * `replyDeferralHours` have passed since that first deferral, then failed with `inbox_disconnected`.
 * Null when the reply may be sent.
 */
async function holdBackReply(
  run: StoredRun,
  reply: Action,
  deps: ExecuteRunDeps,
  move: Move,
): Promise<"superseded" | "deferred" | "gave_up" | null> {
  if (await customerWroteSince(deps.db, run)) {
    await move(reply, "approved", "superseded", { withdrawnBecause: "new_message" });
    return "superseded";
  }
  if (await inboxCanSend(deps)) return null;
  const now = deps.now();
  const hours = deps.replyDeferralHours;
  const since = reply.deferredSince ?? now;
  if (now.getTime() - since.getTime() >= hours * 3_600_000) {
    const failureText = `The Inbox stayed disconnected for ${hours} ${hours === 1 ? "hour" : "hours"}, so the reply was never sent`;
    await move(reply, "approved", "failed", { failureReasonCode: "inbox_disconnected", failureText });
    return "gave_up";
  }
  if (reply.deferredSince === null) {
    await deps.db
      .update(actions)
      .set({ deferredSince: now })
      .where(and(eq(actions.id, reply.id), eq(actions.state, "approved"), isNull(actions.deferredSince)));
  }
  return "deferred";
}

/**
 * Whether the customer wrote after the Run read the Ticket: an inbound Message no Run has read yet
 * (which catches one stamped the same instant as the Run's), or one dated after the newest it read.
 */
async function customerWroteSince(db: Db, run: StoredRun): Promise<boolean> {
  const [read] = await db.select({ latest: max(messages.internalDate) }).from(messages).where(eq(messages.processedByRunId, run.id));
  const since = read?.latest ?? run.startedAt;
  const [newer] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.ticketId, run.ticketId),
        eq(messages.direction, "inbound"),
        or(isNull(messages.processedAt), gt(messages.internalDate, since)),
      ),
    )
    .limit(1);
  return newer !== undefined;
}

/**
 * Sends the claimed reply into the Ticket's thread and marks it succeeded, then stores it as an
 * outbound Message (see `storeSentReply`). A send that may have gone out is reconciled at once.
 */
async function sendReply(
  run: StoredRun,
  reply: Action,
  deps: ExecuteRunDeps,
  move: Move,
  traceId: string | null,
): Promise<void> {
  const { db } = deps;
  const text = replyText(reply);
  const args = await replyArguments({ db, ticketId: run.ticketId, body: text, actionId: reply.id });
  // Nothing was sent: there is no customer Message to answer.
  if (!args) return endInFailure(reply, { state: "failed", failureText: "The Ticket has no customer Message to reply to" }, move);
  // A send that throws may have gone out, like an unclear one.
  const sent = await deps.inbox.send(args).catch((error: unknown) => ({ ok: false as const, error }));
  if (!sent.ok) {
    const outcome = outcomeOfWriteError("error" in sent ? { from: "thrown", error: sent.error } : { from: "send", kind: sent.kind });
    await endInFailure(reply, outcome, move);
    // Confirmed or not, the Ticket is finished from the Actions' states.
    if (outcome.state === "unknown") await reconcileNow(reply, deps, traceId);
    return;
  }
  await move(reply, "executing", "succeeded", { outsideRef: sent.messageId });
  await storeSentReply({ db, inbox: deps.inbox, send: args, sent, bodyMaxChars: deps.bodyMaxChars, now: deps.now() });
}
