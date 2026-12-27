import { eq } from "drizzle-orm";
import type { AgentResult } from "../agent/result";
import type { TicketInput } from "../agent/ticket-input";
import type { PriceTable } from "../config/prices";
import type { Db } from "../db/db";
import { tickets, type ActionState, type TicketStatus } from "../db/schema";
import { loadTicketInput, markMessagesProcessed, unprocessedInboundMessageIds } from "../inbox/hand-off";
import { transitionTicketStatus, type StatusChangeActor } from "../inbox/status";
import { recordRun } from "../ledger/runs";
import type { Tracing } from "../ledger/tracing";
import { createActions, moveAction, type NewAction } from "./actions";
import { actionsForRun } from "./actions-for-run";
import type { ApprovalJobs } from "./jobs";
import { hasActionGoingOut, hasUnsettledAction } from "./ticket-actions";

export interface ProcessTicketDeps {
  db: Db;
  /** Runs the agent on the Ticket: `runAgent` with its dependencies bound, or a canned result in tests. */
  agent: (ticket: TicketInput) => Promise<AgentResult>;
  now: () => Date;
  /** UUIDv7 ids for the Run and any reply Action built from its Draft. */
  newId: () => string;
  prices: PriceTable;
  jobs: ApprovalJobs;
  /** Traces each Run under the Ticket's session; `untraced` when tracing is off. */
  tracing: Pick<Tracing, "withTrace">;
  log: (line: string) => void;
}

export type ProcessTicketOutcome =
  | { kind: "unknown_ticket" }
  | { kind: "no_work" }
  /** An earlier Run's Actions are still going out; the job was sent again for later. */
  | { kind: "waiting_for_actions" }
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
 * It holds up when the Ticket moves under it: it waits while an earlier change or reply is going
 * out; a plan for a Ticket that left `processing` mid-Run is dropped; a plan made before the
 * customer wrote again is withdrawn as it is stored and the job sent again; and an Auto plan waits
 * for approval while an earlier Action's outcome is unsettled.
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
  if (messageIds.length === 0) return { kind: "no_work" };
  if (await hasActionGoingOut({ db, ticketId })) {
    // The next Run must read the thread after that change or reply, so it waits for it.
    const startAfter = new Date(deps.now().getTime() + WAIT_FOR_ACTIONS_SECONDS * 1000);
    await sendLogged(deps, `processTicket for Ticket ${ticketId}`, () => deps.jobs.processTicket({ ticketId, startAfter }));
    return { kind: "waiting_for_actions" };
  }

  const runId = deps.newId();
  const startedAt = deps.now();
  const traced = await deps.tracing.withTrace({ sessionId: ticketId, name: "run" }, () => deps.agent(ticket));
  const result = guardMissingDraft(traced.value);
  const finishedAt = deps.now();
  const planned = actionsForRun(result, { ticketId, newActionId: deps.newId });

  const followUps = await db.transaction(async (tx): Promise<{ executeRun: boolean; processTicketAgain: boolean }> => {
    // Locked as ingestion locks it, so no Message or status change lands while the plan is stored.
    const [current] = await tx.select({ status: tickets.status }).from(tickets).where(eq(tickets.id, ticketId)).for("update");
    await recordRun({ db: tx, runId, ticketId, result, startedAt, finishedAt, attempt: 1, trace: traced.trace, prices: deps.prices });
    await markMessagesProcessed({ db: tx, messageIds, runId, now: finishedAt });

    // A Ticket that left `processing` while the agent ran (closed, answered) keeps its status and gets no plan.
    if (current?.status !== "processing") return { executeRun: false, processTicketAgain: false };

    // While an earlier change or reply has an outcome nobody has dealt with, an Auto plan waits for
    // the Operator instead, so the failure is seen before anything else goes out.
    const held = result.route === "auto" && (await hasUnsettledAction({ db: tx, ticketId }));
    const target = ROUTE_TARGETS[held ? "approval" : result.route];

    // The customer wrote while the agent ran: this plan answers an older thread, so it is withdrawn
    // as it is stored, and the Ticket stays `processing` for the Run that reads the new Message.
    if ((await unprocessedInboundMessageIds({ db: tx, ticketId })).length > 0) {
      if (target.actions !== null) {
        await storeWithdrawn({ db: tx, runId, actions: planned, state: target.actions, now: finishedAt });
      }
      return { executeRun: false, processTicketAgain: true };
    }

    const moved = await transitionTicketStatus({
      db: tx,
      ticketId,
      from: "processing",
      to: target.ticket,
      reasonCode: target.ticket === "needs_operator" ? result.reasonCodes[0] : undefined,
      actor: ROUTING_RULES,
      now: finishedAt,
    });
    if (!moved.changed) throw new Error(`processTicket: the Ticket couldn't move to ${target.ticket} (${moved.why})`);
    if (target.actions === null) return { executeRun: false, processTicketAgain: false };
    await createActions({ db: tx, runId, actions: planned, state: target.actions, actor: ROUTING_RULES, now: finishedAt });
    return { executeRun: target.actions === "approved" && planned.length > 0, processTicketAgain: false };
  });

  if (followUps.executeRun) {
    await sendLogged(deps, `executeRun for Run ${runId}`, () => deps.jobs.executeRun({ runId }));
  }
  if (followUps.processTicketAgain) {
    await sendLogged(deps, `processTicket for Ticket ${ticketId}`, () => deps.jobs.processTicket({ ticketId }));
  }
  return { kind: "ran", runId };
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

/** Sends a follow-up job after commit. A failed send is only logged: the sweep, or the job already queued for the Ticket, finds the work again. */
async function sendLogged(deps: ProcessTicketDeps, what: string, send: () => Promise<void>): Promise<void> {
  try {
    await send();
  } catch (error) {
    deps.log(`processTicket: couldn't send ${what}, left for the sweep or the queued job (${String(error)})`);
  }
}
