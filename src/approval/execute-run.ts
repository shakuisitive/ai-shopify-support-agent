import { and, asc, eq, gt, isNull, max, or } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, inbox as inboxes, messages } from "../db/schema";
import type { InboxAdapter } from "../inbox/adapter";
import { ingestMessage } from "../inbox/ingest";
import { replyArguments, sentReplyMessage } from "../inbox/send";
import { transitionTicketStatus } from "../inbox/status";
import { looksLikeUuid } from "../inbox/ticket-id";
import { getRun, type StoredRun } from "../ledger/runs";
import type { Tracing } from "../ledger/tracing";
import type { RefundOrderPayload, StoreWrites, UpdateShippingAddressPayload } from "../store/writes";
import { moveAction, type Action, type ActionChanges } from "./actions";
import { payloadVariables } from "./plan-steps";

export interface ExecuteRunDeps {
  db: Db;
  store: Pick<StoreWrites, "createRefund" | "updateShippingAddress">;
  inbox: Pick<InboxAdapter, "send" | "getSentInternalDate">;
  now: () => Date;
  tracing: Pick<Tracing, "withTrace">;
  /** `INBOX_BODY_MAX_CHARS`, for storing the sent reply as a Message. */
  bodyMaxChars: number;
  log: (line: string) => void;
}

export type ExecuteRunOutcome =
  | { kind: "unknown_run" }
  /** Nothing of the Run is `approved`: it already ran, or was never approved. */
  | { kind: "nothing_approved" }
  /** One of the Run's Actions is `executing` (another job has it, or one was cut off): left to that job or the sweep. */
  | { kind: "in_progress" }
  /** A cancel waits: this executor doesn't run cancels. */
  | { kind: "cancel_not_run" }
  | { kind: "ran" };

const EXECUTOR = { by: "executor" } as const;

/** One of the executor's Action moves, its audit entry carrying the job's trace id. */
type Move = (action: Action, from: "approved" | "executing", to: "executing" | "succeeded" | "superseded", changes?: ActionChanges) => Promise<{ moved: boolean }>;

/**
 * Runs a Run's `approved` Actions: the change first, then the reply only once the change has
 * succeeded (a reply-only Run sends at once). Each Action is claimed (`approved` → `executing`) in
 * its own transaction before its outside call, so of two jobs on one Run only one makes each call.
 * The change's stored payload is sent as stored; the reply is the Operator's edit when there is
 * one, else the draft, and is stored as an outbound Message with Gmail's time. A newer customer
 * Message than the Run's withdraws the reply before its claim. When every Action has succeeded, the
 * Ticket moves `executing` → `answered`, unless it has moved on.
 *
 * The job runs in a trace in the Ticket's session, and every audit entry it writes carries the
 * trace id. A failed outside call throws, leaving its Action `executing`: a retried job then finds it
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

  const changes = planned.filter((a) => a.kind !== "send_reply");
  for (const change of changes) {
    if (change.state !== "approved") continue;
    if (change.kind === "cancel_order") {
      deps.log(`executeRun: Run ${run.id} has a cancel, which this executor doesn't run`);
      return { kind: "cancel_not_run" };
    }
    if (!(await move(change, "approved", "executing")).moved) return { kind: "in_progress" };
    const outsideRef = await runChange(change, deps.store);
    await move(change, "executing", "succeeded", outsideRef ? { outsideRef } : undefined);
  }

  // The reply only follows a change that succeeded.
  const changesDone = (await load()).filter((a) => a.kind !== "send_reply").every((a) => a.state === "succeeded");
  const reply = planned.find((a) => a.kind === "send_reply" && a.state === "approved");
  if (reply && changesDone) {
    if (await customerWroteSince(db, run)) {
      await move(reply, "approved", "superseded", { withdrawnBecause: "new_message" });
    } else {
      if (!(await move(reply, "approved", "executing")).moved) return { kind: "in_progress" };
      await sendReply(run, reply, deps, move);
    }
  }

  if ((await load()).every((a) => a.state === "succeeded")) {
    // Stale when the Ticket moved on (a new Message): its status is then left as it is.
    await transitionTicketStatus({ db, ticketId: run.ticketId, from: "executing", to: "answered", actor: EXECUTOR, now: deps.now(), traceId });
  }
  return { kind: "ran" };
}

/** Sends the change's stored payload as stored; returns the outside reference (the refund id) if any. */
async function runChange(change: Action, store: ExecuteRunDeps["store"]): Promise<string | undefined> {
  switch (change.kind) {
    case "refund_order":
      return (await store.createRefund(JSON.parse(change.payload) as RefundOrderPayload)).refundId;
    case "update_shipping_address":
      await store.updateShippingAddress(JSON.parse(change.payload) as UpdateShippingAddressPayload);
      return undefined;
    default:
      throw new Error(`executeRun can't run a ${change.kind} change`);
  }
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
 * outbound Message with Gmail's `internalDate`. If that read fails nothing is stored: the poller
 * stores Gmail's copy, which carries the Action id, with Gmail's time.
 */
async function sendReply(
  run: StoredRun,
  reply: Action,
  deps: ExecuteRunDeps,
  move: Move,
): Promise<void> {
  const { db } = deps;
  const text = reply.editedText ?? payloadVariables<{ text: string }>(reply.payload).text;
  const args = await replyArguments({ db, ticketId: run.ticketId, body: text, actionId: reply.id });
  if (!args) throw new Error("executeRun: the Ticket has no customer Message to reply to");
  const sent = await deps.inbox.send(args);
  if (!sent.ok) throw new Error(`executeRun: the reply was not sent (${sent.kind})`);
  await move(reply, "executing", "succeeded", { outsideRef: sent.messageId });

  const internalDate = await deps.inbox.getSentInternalDate(sent.messageId).catch(() => null);
  const [recorded] = await db.select({ address: inboxes.address }).from(inboxes);
  if (!internalDate || !recorded) return;
  await ingestMessage({
    db,
    message: sentReplyMessage({ send: args, sent, inboxAddress: recorded.address, internalDate }),
    inbox: { address: recorded.address },
    bodyMaxChars: deps.bodyMaxChars,
    now: deps.now(),
  });
}
