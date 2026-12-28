import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions } from "../db/schema";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { resolutionsForTickets, type Resolution } from "../ledger/resolution";
import { latestRouteForTickets, runsForTicket, type TicketRun } from "../ledger/runs";
import type { StorePolicy } from "../store/policy";
import type { NeedsYouAction, Settlement } from "./needs-you";
import { runCard, type RunCard } from "./run-card";
import { actionFates, type ActionFate, type HistoryAction, type Rejection } from "./run-history";
import { NEEDS_YOU_ACTION_COLUMNS } from "./ticket-actions";

export interface TicketRunView {
  /** The approval card of the Ticket's latest Run; null before its first Run. */
  card: RunCard | null;
  /** The latest Run's Actions as the Needs-you detail reads them, in `seq` order. */
  actions: NeedsYouAction[];
  /** Each Action an Operator settled with "It happened" / "It didn't happen", by Action id. */
  settlements: Map<string, Settlement>;
  /** Who retried a failed reply and when, by the new reply's Action id. */
  retries: Map<string, { by: string; at: Date }>;
  /** How the Ticket was handled, once it is answered or closed; else null. */
  resolution: Resolution | null;
  /** The Operator who last approved a plan and who last edited a reply on the Ticket, by name. */
  resolvedBy: { approvedBy: string | null; editedBy: string | null };
  /** Every Run of the Ticket, oldest first, with its cost and trace, and the Ticket's total cost. */
  costs: { runs: TicketRun[]; totalCostMicros: number };
  /**
   * What became of each Run's Actions, in words, by Run id; withdrawn Runs included, which show
   * nowhere else. A Run with no Actions has no entry.
   */
  history: Map<string, ActionFate[]>;
}

/**
 * What the Ticket view shows of the Ticket's Runs: the latest Run's card, its Actions with what
 * reconcile last found, who settled which unclear Action and who retried which reply, and when (a
 * check that confirmed one isn't a settlement), the Resolution with who approved or edited, and
 * every Run's cost. `now` and the trace retention decide which trace links have probably expired.
 * Feed `needsYouView` for the Needs-you detail.
 */
export async function ticketRunView(input: {
  db: Db;
  ticketId: string;
  policy: Pick<StorePolicy, "getSection">;
  now: Date;
  traceRetentionDays?: number;
}): Promise<TicketRunView> {
  const { db, ticketId } = input;
  const [latest, trail, resolutions, costs, ticketActions] = await Promise.all([
    latestRouteForTickets({ db, ticketIds: [ticketId] }),
    auditTrailForTicket({ db, ticketId }),
    resolutionsForTickets({ db, ticketIds: [ticketId] }),
    runsForTicket({ db, ticketId, now: input.now, traceRetentionDays: input.traceRetentionDays }),
    db
      .select({
        id: actions.id,
        runId: actions.runId,
        kind: actions.kind,
        state: actions.state,
        withdrawnBecause: actions.withdrawnBecause,
        changedFields: actions.changedFields,
        retryOfActionId: actions.retryOfActionId,
        reconcileResult: actions.reconcileResult,
      })
      .from(actions)
      .where(eq(actions.ticketId, ticketId))
      .orderBy(asc(actions.seq)),
  ]);
  const latestRunId = latest.get(ticketId)?.runId;
  const card = latestRunId ? await runCard({ db, runId: latestRunId, policy: input.policy }) : null;
  const rows = card
    ? await db.select(NEEDS_YOU_ACTION_COLUMNS).from(actions).where(eq(actions.runId, card.run.id)).orderBy(asc(actions.seq))
    : [];
  const settlements = new Map<string, Settlement>();
  const retries = new Map<string, { by: string; at: Date }>();
  const rejections = new Map<string, Rejection>();
  let approved: { by: string; at: Date } | null = null;
  let edited: { by: string; at: Date } | null = null;
  // Entries written in the same millisecond come back in any order, so the latest is picked by time.
  const later = (current: { at: Date } | null, at: Date) => current === null || at >= current.at;
  for (const entry of trail) {
    if (!entry.operator) continue;
    const by = entry.operator.name;
    if (entry.kind === "action_state" && entry.actor === "operator" && entry.fromState === "unknown" && entry.actionId) {
      settlements.set(entry.actionId, { by, at: entry.at, happened: entry.toState === "succeeded" });
    }
    if (entry.kind === "send_retried" && entry.actionId) retries.set(entry.actionId, { by, at: entry.at });
    if (entry.kind === "action_state" && entry.fromState === "awaiting_approval" && entry.toState === "approved" && later(approved, entry.at)) {
      approved = { by, at: entry.at };
    }
    if (entry.kind === "reply_edited" && later(edited, entry.at)) edited = { by, at: entry.at };
    if (entry.kind === "action_state" && entry.toState === "rejected" && entry.actionId) {
      rejections.set(entry.actionId, { by, reason: entry.detail?.rejectReason ?? null, note: entry.note });
    }
  }
  return {
    card,
    actions: rows,
    settlements,
    retries,
    resolution: resolutions.get(ticketId) ?? null,
    resolvedBy: { approvedBy: approved?.by ?? null, editedBy: edited?.by ?? null },
    costs,
    history: historyByRun(ticketActions, { settlements, retries, rejections }),
  };
}

function historyByRun(
  rows: readonly (HistoryAction & { runId: string })[],
  ctx: Parameters<typeof actionFates>[1],
): Map<string, ActionFate[]> {
  const byRun = new Map<string, HistoryAction[]>();
  for (const { runId, ...action } of rows) byRun.set(runId, [...(byRun.get(runId) ?? []), action]);
  return new Map([...byRun].map(([runId, runActions]) => [runId, actionFates(runActions, ctx)]));
}
