import { asc, eq } from "drizzle-orm";
import type { DraftToolResult } from "../agent/result";
import type { Db } from "../db/db";
import { actions, tickets, type ActionState } from "../db/schema";
import { getRun, type StoredRun } from "../ledger/runs";
import type { StorePolicy } from "../store/policy";
import type { Snapshot } from "../store/snapshot";
import { checksForRun, type Check } from "./checks";
import { decisionOf, type RunDecision } from "./run-decision";
import { payloadVariables, planSteps, type PlanAction, type PlanStep } from "./plan-steps";
import { summaryLine } from "./summary-line";
import { unsettledActions, type UnsettledAction } from "./ticket-actions";

/** One of the Run's Actions as the card shows it. */
export interface CardAction extends PlanAction {
  state: ActionState;
  stateChangedAt: Date;
  editedText: string | null;
  /** When the reply first waited for a disconnected Inbox; null when it never did. */
  deferredSince: Date | null;
}

export interface CitedSection {
  id: string;
  /** Null when the Store policy no longer has this section. */
  title: string | null;
  text: string | null;
}

export interface RunCard {
  run: StoredRun;
  ticket: { id: string; customerName: string | null; customerEmail: string; waitingSince: Date | null };
  /** In `seq` order. */
  actions: CardAction[];
  summaryLine: string;
  planSteps: PlanStep[];
  /** The reply the plan sends: the Operator's edit when there is one, else the draft. Null with no reply Action. */
  reply: string | null;
  /** Who the reply is to, for "Reply to {first name}". */
  firstName: string;
  snapshot: Snapshot | null;
  policySections: CitedSection[];
  checks: Check[];
  /** What the Draft asked each tool and what came back, in call order. */
  toolCalls: DraftToolResult[];
  costMicros: number;
  traceUrl: string | null;
  decision: RunDecision;
  /** Earlier Actions on the Ticket nobody has settled; while the decision is pending, they are why an Auto Run waits. */
  unsettled: UnsettledAction[];
}

function firstNameOf(snapshot: Snapshot | null, customerName: string | null): string {
  return snapshot?.customerFirstName?.trim() || customerName?.trim().split(/\s+/)[0] || "the customer";
}

/**
 * Everything the approval card shows for one Run: its Actions in `seq` order, the summary line,
 * plan steps and checks written by code, the reply, the Snapshot, the cited Policy sections' text,
 * the tool calls, the cost, the trace link and where the decision stands. Null for an unknown Run.
 */
export async function runCard(input: { db: Db; runId: string; policy: Pick<StorePolicy, "getSection"> }): Promise<RunCard | null> {
  const run = await getRun({ db: input.db, runId: input.runId });
  if (!run) return null;
  const [ticket] = await input.db
    .select({ id: tickets.id, customerName: tickets.customerName, customerEmail: tickets.customerEmail, waitingSince: tickets.waitingSince })
    .from(tickets)
    .where(eq(tickets.id, run.ticketId));
  if (!ticket) return null;
  const rows = await input.db.select().from(actions).where(eq(actions.runId, run.id)).orderBy(asc(actions.seq));
  const runActions = rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    seq: row.seq,
    state: row.state,
    stateChangedAt: row.stateChangedAt,
    payload: row.payload,
    editedText: row.editedText,
    deferredSince: row.deferredSince,
    withdrawnBecause: row.withdrawnBecause,
  }));
  const firstName = firstNameOf(run.snapshot, ticket.customerName);
  const replyAction = runActions.find((a) => a.kind === "send_reply");
  const reply = replyAction
    ? (replyAction.editedText ?? payloadVariables<{ text: string }>(replyAction.payload).text)
    : null;
  const decision = await decisionOf(input.db, run, runActions);
  return {
    run,
    ticket,
    actions: runActions.map(({ withdrawnBecause: _withdrawnBecause, ...action }) => action),
    summaryLine: summaryLine(run),
    planSteps: planSteps(runActions, run.snapshot, firstName),
    reply,
    firstName,
    snapshot: run.snapshot,
    policySections: run.citedSectionIds.map((id) => {
      const section = input.policy.getSection(id);
      return { id, title: section?.title ?? null, text: section?.text ?? null };
    }),
    checks: checksForRun(run),
    toolCalls: run.toolCalls,
    costMicros: run.costMicros,
    traceUrl: run.trace?.traceUrl ?? null,
    decision,
    unsettled: decision.kind === "pending" ? await unsettledActions({ db: input.db, ticketId: run.ticketId }) : [],
  };
}
