import { eq } from "drizzle-orm";
import type { AgentResult, ReasonCode } from "../agent/result";
import type { TicketInput } from "../agent/ticket-input";
import type { PriceTable } from "../config/prices";
import type { Db } from "../db/db";
import { tickets, type ActionState, type TicketStatus } from "../db/schema";
import { loadTicketInput, markMessagesProcessed, runHandledMessages, unprocessedInboundMessageIds } from "../inbox/hand-off";
import { transitionTicketStatus, type StatusChangeActor } from "../inbox/status";
import { latestRunForTicket, recordRun, type ErrorRunResult, type RunTrace } from "../ledger/runs";
import { spendCapStatus } from "../ledger/spend";
import type { Tracing } from "../ledger/tracing";
import { errorName } from "../shared/error-name";
import { createActions, moveAction, type NewAction } from "./actions";
import { actionsForRun } from "./actions-for-run";
import { isRetryableFailure, MAX_ATTEMPTS, nextAttempt, type RetryDelaysSeconds } from "./attempts";
import type { ApprovalJobs } from "./jobs";
import { pendingStaleRerun } from "./stale-rerun";
import { hasActionGoingOut, hasUnsettledAction } from "./ticket-actions";

/** What each Run tells the agent. */
export interface AgentRunOptions {
  /** False once the spend cap is reached. */
  modelCallsAllowed: boolean;
}

export interface ProcessTicketDeps {
  db: Db;
  /**
   * Runs the agent on the Ticket: `runAgent` with its dependencies bound, or a canned result in tests.
   * With model calls not allowed (the spend cap is reached) it must make none.
   */
  agent: (ticket: TicketInput, options: AgentRunOptions) => Promise<AgentResult>;
  now: () => Date;
  /** UUIDv7 ids for the Run and any reply Action built from its Draft. */
  newId: () => string;
  prices: PriceTable;
  jobs: ApprovalJobs;
  /** Traces each Run under the Ticket's session; `untraced` when tracing is off. */
  tracing: Pick<Tracing, "withTrace" | "traceOfFailure">;
  /** `MODEL_SPEND_CAP_USD` in micro-dollars; null for no cap. */
  spendCapMicros: number | null;
  /** The waits before a failed Run's second and third attempt. */
  retryDelaysSeconds: RetryDelaysSeconds;
  log: (line: string) => void;
}

export type ProcessTicketOutcome =
  | { kind: "unknown_ticket" }
  | { kind: "no_work" }
  /** An earlier Run's Actions are still going out; the job was sent again for later. */
  | { kind: "waiting_for_actions" }
  /** The last attempt couldn't reach the store or its agent call threw, and the next isn't due yet; the job was sent again for then. */
  | { kind: "waiting_for_retry"; dueAt: Date }
  | { kind: "ran"; runId: string };

/** How long a Run waits before looking again while an earlier change or reply is going out. */
const WAIT_FOR_ACTIONS_SECONDS = 30;

const ROUTING_RULES: StatusChangeActor = { by: "routing_rules" };

/** Where each Route takes the Ticket and its Actions. An Escalate Run has no Actions. */
const ROUTE_TARGETS = {
  auto: { ticket: "executing", actions: "approved" },
  approval: { ticket: "awaiting_approval", actions: "awaiting_approval" },
  escalate: { ticket: "needs_operator", actions: null },
} as const satisfies Record<AgentResult["route"], { ticket: TicketStatus; actions: ActionState | null }>;

/**
 * Why the Operator gets a Ticket whose last attempt failed: the store outage, whatever the Run's own
 * first code, or an agent that couldn't run. Null when the Run didn't fail that way.
 */
function failedAttemptReason(result: AgentResult | ErrorRunResult): ReasonCode | null {
  if (!isRetryableFailure(result)) return null;
  return result.outcome === "error" ? "agent_unavailable" : "store_unavailable";
}

/**
 * An Auto or Approval Route always carries a Draft. If one ever comes back without it, the Run is
 * recorded as a failed Draft and Escalates, so nothing is planned without a reply to send.
 */
function guardMissingDraft(result: AgentResult): AgentResult {
  if (result.route === "escalate" || result.draft !== null) return result;
  return {
    ...result,
    route: "escalate",
    reasonCodes: ["draft_failed", ...result.reasonCodes.filter((code) => code !== "draft_failed")],
    outcome: "draft_failed",
    actions: [],
    thresholdSides: null,
  };
}

/**
 * One Ticket, one Run at most. Reads the Ticket and the ids of its unprocessed customer Messages,
 * runs the agent inside a trace in the Ticket's session, and in one transaction records the Run with
 * that trace, marks exactly those Messages processed, stores the Run's Actions and moves the Ticket
 * out of `processing` by its Route. Only after that commits does it send `executeRun` for an Auto Run
 * with Actions.
 *
 * Each Run checks the spend cap first, and the agent makes no model call past it. A Run that couldn't
 * reach the store, or whose agent call threw (recorded as an `error` Run), is tried again: the Run is
 * recorded with its attempt number but its Messages stay unprocessed, and the job is sent for when
 * the next attempt is due. The attempt and due time are read from the Ticket's latest Run. After the
 * third attempt the Messages are marked and the Ticket goes to the Operator.
 *
 * It holds up when the Ticket moves under it: it waits while an earlier change or reply is going
 * out; a plan for a Ticket that left `processing` mid-Run is dropped; a plan made before the
 * customer wrote again is withdrawn as it is stored and the job sent again; and an Auto plan waits
 * for approval while an earlier Action's outcome is unsettled.
 *
 * A plan that went stale before it ran is owed one fresh Run, even with no new Message: that Run
 * names the stale one (`rerunOfRunId`), as does each of its later attempts. A Run that reads a new
 * customer Message answers that Message, so it is a first Run again, not the re-run.
 */
export async function processTicket(input: { ticketId: string; deps: ProcessTicketDeps }): Promise<ProcessTicketOutcome> {
  const { ticketId, deps } = input;
  const { db } = deps;

  const ticket = await loadTicketInput({ db, ticketId });
  if (ticket === null) {
    deps.log(`processTicket: no Ticket ${ticketId}, nothing to do`);
    return { kind: "unknown_ticket" };
  }
  const messageIds = await unprocessedInboundMessageIds({ db, ticketId });
  const rerunOfRunId = messageIds.length === 0 ? await pendingStaleRerun({ db, ticketId }) : null;
  if (messageIds.length === 0 && rerunOfRunId === null) return { kind: "no_work" };
  if (await hasActionGoingOut({ db, ticketId })) {
    // The next Run must read the thread after that change or reply, so it waits for it.
    const startAfter = new Date(deps.now().getTime() + WAIT_FOR_ACTIONS_SECONDS * 1000);
    await sendProcessTicket(deps, ticketId, startAfter);
    return { kind: "waiting_for_actions" };
  }

  const latest = await latestRunForTicket({ db, ticketId });
  const prior = latest && { ...latest, handledMessages: await runHandledMessages({ db, runId: latest.id }) };
  const { attempt, dueAt } = nextAttempt(prior, deps.retryDelaysSeconds);
  const startedAt = deps.now();
  if (dueAt !== null && startedAt < dueAt) {
    await sendProcessTicket(deps, ticketId, dueAt);
    return { kind: "waiting_for_retry", dueAt };
  }

  const { allowed: modelCallsAllowed } = await spendCapStatus({ db, capMicros: deps.spendCapMicros });
  const runId = deps.newId();
  const ran = await runTraced(deps, ticket, { modelCallsAllowed });
  const result = ran.result.outcome === "error" ? ran.result : guardMissingDraft(ran.result);
  const finishedAt = deps.now();
  const planned = result.outcome === "error" ? [] : actionsForRun(result, { ticketId, newActionId: deps.newId });
  const handOverReason = attempt >= MAX_ATTEMPTS ? failedAttemptReason(result) : null;
  // An error Run is always retryable, so it is either tried again here or handed over above.
  const retryAt =
    handOverReason === null && isRetryableFailure(result)
      ? nextAttempt({ ...result, attempt, finishedAt, handledMessages: false }, deps.retryDelaysSeconds).dueAt
      : null;

  const followUps = await db.transaction(async (tx): Promise<FollowUps> => {
    // Locked as ingestion locks it, so no Message or status change lands while the plan is stored.
    const [current] = await tx.select({ status: tickets.status }).from(tickets).where(eq(tickets.id, ticketId)).for("update");
    await recordRun({
      db: tx,
      runId,
      ticketId,
      result,
      startedAt,
      finishedAt,
      attempt,
      trace: ran.trace,
      prices: deps.prices,
      ...(rerunOfRunId !== null ? { rerunOfRunId } : {}),
    });

    // Another attempt is due later: the Messages stay unprocessed for it, and nothing else changes.
    if (retryAt !== null && current?.status === "processing") return { ...NO_FOLLOW_UPS, retryAt };
    await markMessagesProcessed({ db: tx, messageIds, runId, now: finishedAt });

    // A Ticket that left `processing` while the agent ran (closed, answered) keeps its status and gets no plan.
    if (current?.status !== "processing") return NO_FOLLOW_UPS;

    // While an earlier change or reply has an outcome nobody has dealt with, an Auto plan waits for
    // the Operator instead, so the failure is seen before anything else goes out.
    const route = result.outcome === "error" ? "escalate" : result.route;
    const held = route === "auto" && (await hasUnsettledAction({ db: tx, ticketId }));
    const target = ROUTE_TARGETS[held ? "approval" : route];

    // The customer wrote while the agent ran: this plan answers an older thread, so it is withdrawn
    // as it is stored, and the Ticket stays `processing` for the Run that reads the new Message.
    if ((await unprocessedInboundMessageIds({ db: tx, ticketId })).length > 0) {
      if (target.actions !== null) {
        await storeWithdrawn({ db: tx, runId, actions: planned, state: target.actions, now: finishedAt });
      }
      return { ...NO_FOLLOW_UPS, processTicketAgain: true };
    }

    const moved = await transitionTicketStatus({
      db: tx,
      ticketId,
      from: "processing",
      to: target.ticket,
      reasonCode: target.ticket === "needs_operator" ? (handOverReason ?? firstReasonCode(result)) : undefined,
      actor: ROUTING_RULES,
      now: finishedAt,
    });
    if (!moved.changed) throw new Error(`processTicket: the Ticket couldn't move to ${target.ticket} (${moved.why})`);
    if (target.actions === null) return NO_FOLLOW_UPS;
    await createActions({ db: tx, runId, actions: planned, state: target.actions, actor: ROUTING_RULES, now: finishedAt });
    return { ...NO_FOLLOW_UPS, executeRun: target.actions === "approved" && planned.length > 0 };
  });

  if (followUps.executeRun) {
    await sendLogged(deps, `executeRun for Run ${runId}`, () => deps.jobs.executeRun({ runId }));
  }
  if (followUps.processTicketAgain) {
    await sendProcessTicket(deps, ticketId);
  }
  const { retryAt: startAfter } = followUps;
  if (startAfter !== null) {
    await sendProcessTicket(deps, ticketId, startAfter);
  }
  return { kind: "ran", runId };
}

/** What to send once the Run commits. */
interface FollowUps {
  executeRun: boolean;
  /** Customer Messages arrived during the Run. */
  processTicketAgain: boolean;
  /** When the next attempt of a failed Run is due. */
  retryAt: Date | null;
}

const NO_FOLLOW_UPS: FollowUps = { executeRun: false, processTicketAgain: false, retryAt: null };

const firstReasonCode = (result: AgentResult | ErrorRunResult): ReasonCode | undefined =>
  result.outcome === "error" ? undefined : result.reasonCodes[0];

/**
 * Runs the agent inside a trace in the Ticket's session. A throw becomes a retryable `error` result
 * that keeps the failed span's trace; only the error's class is logged, as its message may quote the
 * customer or a request.
 */
async function runTraced(
  deps: ProcessTicketDeps,
  ticket: TicketInput,
  options: AgentRunOptions,
): Promise<{ result: AgentResult | ErrorRunResult; trace: RunTrace | null }> {
  try {
    const traced = await deps.tracing.withTrace({ sessionId: ticket.ticketId, name: "run" }, () => deps.agent(ticket, options));
    return { result: traced.value, trace: traced.trace };
  } catch (error) {
    deps.log(`processTicket: the agent failed on Ticket ${ticket.ticketId} (${errorName(error)})`);
    return { result: { outcome: "error", retryable: true }, trace: deps.tracing.traceOfFailure(error) };
  }
}

/** Stores a Run's Actions and supersedes them at once, as a newer Message makes them answer an older thread. */
async function storeWithdrawn(input: { db: Db; runId: string; actions: readonly NewAction[]; state: ActionState; now: Date }) {
  const { db, runId, state, now } = input;
  await createActions({ db, runId, actions: input.actions, state, actor: ROUTING_RULES, now });
  for (const action of input.actions) {
    const moved = await moveAction({
      db,
      actionId: action.id,
      from: state,
      to: "superseded",
      actor: ROUTING_RULES,
      now,
      changes: { withdrawnBecause: "new_message" },
    });
    if (!moved.moved) throw new Error(`processTicket: couldn't withdraw Action ${action.id} (${moved.why})`);
  }
}

/** Sends the Ticket's `processTicket` job again, at once or not before `startAfter`; a failed send is only logged. */
const sendProcessTicket = (deps: ProcessTicketDeps, ticketId: string, startAfter?: Date) =>
  sendLogged(deps, `processTicket for Ticket ${ticketId}`, () => deps.jobs.processTicket({ ticketId, startAfter }));

/** Sends a follow-up job after commit. A failed send is only logged: the sweep, or the job already queued for the Ticket, finds the work again. */
async function sendLogged(deps: ProcessTicketDeps, what: string, send: () => Promise<void>): Promise<void> {
  try {
    await send();
  } catch (error) {
    deps.log(`processTicket: couldn't send ${what}, left for the sweep or the queued job (${String(error)})`);
  }
}
