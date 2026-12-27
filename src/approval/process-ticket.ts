import type { AgentResult } from "../agent/result";
import type { TicketInput } from "../agent/ticket-input";
import type { PriceTable } from "../config/prices";
import type { Db } from "../db/db";
import type { ActionState, TicketStatus } from "../db/schema";
import { loadTicketInput, markMessagesProcessed, unprocessedInboundMessageIds } from "../inbox/hand-off";
import { transitionTicketStatus, type StatusChangeActor } from "../inbox/status";
import { recordRun } from "../ledger/runs";
import { createActions } from "./actions";
import { actionsForRun } from "./actions-for-run";
import type { ApprovalJobs } from "./jobs";

export interface ProcessTicketDeps {
  db: Db;
  /** Runs the agent on the Ticket: `runAgent` with its dependencies bound, or a canned result in tests. */
  agent: (ticket: TicketInput) => Promise<AgentResult>;
  now: () => Date;
  /** UUIDv7 ids for the Run and any reply Action built from its Draft. */
  newId: () => string;
  prices: PriceTable;
  jobs: ApprovalJobs;
  log: (line: string) => void;
}

export type ProcessTicketOutcome = { kind: "unknown_ticket" } | { kind: "no_work" } | { kind: "ran"; runId: string };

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
 * runs the agent, and in one transaction records the Run, marks exactly those Messages processed,
 * stores the Run's Actions and moves the Ticket out of `processing` by its Route. Only after that
 * commits does it send `executeRun` for an Auto Run with Actions.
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

  const runId = deps.newId();
  const startedAt = deps.now();
  const result = guardMissingDraft(await deps.agent(ticket));
  const finishedAt = deps.now();
  const target = ROUTE_TARGETS[result.route];
  const planned = actionsForRun(result, { ticketId, newActionId: deps.newId });

  const storedActions = await db.transaction(async (tx) => {
    await recordRun({ db: tx, runId, ticketId, result, startedAt, finishedAt, attempt: 1, trace: null, prices: deps.prices });
    await markMessagesProcessed({ db: tx, messageIds, runId, now: finishedAt });
    const moved = await transitionTicketStatus({
      db: tx,
      ticketId,
      from: "processing",
      to: target.ticket,
      reasonCode: target.ticket === "needs_operator" ? result.reasonCodes[0] : undefined,
      actor: ROUTING_RULES,
      now: finishedAt,
    });
    if (!moved.changed && moved.why !== "stale") {
      throw new Error(`processTicket: the Ticket couldn't move to ${target.ticket} (${moved.why})`);
    }
    // A Ticket that left `processing` while the agent ran keeps its new status and gets no plan.
    if (!moved.changed || target.actions === null) return 0;
    await createActions({ db: tx, runId, actions: planned, state: target.actions, actor: ROUTING_RULES, now: finishedAt });
    return planned.length;
  });

  if (result.route === "auto" && storedActions > 0) {
    try {
      await deps.jobs.executeRun({ runId });
    } catch (error) {
      deps.log(`processTicket: couldn't send executeRun for Run ${runId}, the sweep will (${String(error)})`);
    }
  }
  return { kind: "ran", runId };
}
