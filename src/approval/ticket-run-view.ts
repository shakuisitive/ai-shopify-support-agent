import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions } from "../db/schema";
import { auditTrailForTicket } from "../ledger/audit-entries";
import { latestRouteForTickets } from "../ledger/runs";
import type { StorePolicy } from "../store/policy";
import type { NeedsYouAction, Settlement } from "./needs-you";
import { runCard, type RunCard } from "./run-card";

export interface TicketRunView {
  /** The approval card of the Ticket's latest Run; null before its first Run. */
  card: RunCard | null;
  /** The latest Run's Actions as the Needs-you detail reads them, in `seq` order. */
  actions: NeedsYouAction[];
  /** Each Action an Operator settled with "It happened" / "It didn't happen", by Action id. */
  settlements: Map<string, Settlement>;
}

/**
 * What the Ticket view shows of the Ticket's Runs: the latest Run's card, its Actions with what
 * reconcile last found, and who settled which unclear Action and when (a check that confirmed one
 * isn't a settlement). Feed `needsYouView` for the Needs-you detail.
 */
export async function ticketRunView(input: { db: Db; ticketId: string; policy: Pick<StorePolicy, "getSection"> }): Promise<TicketRunView> {
  const latest = (await latestRouteForTickets({ db: input.db, ticketIds: [input.ticketId] })).get(input.ticketId);
  const card = latest ? await runCard({ db: input.db, runId: latest.runId, policy: input.policy }) : null;
  if (!card) return { card: null, actions: [], settlements: new Map() };

  const [rows, trail] = await Promise.all([
    input.db
      .select({
        id: actions.id,
        kind: actions.kind,
        state: actions.state,
        failureText: actions.failureText,
        failureReasonCode: actions.failureReasonCode,
        reconcileResult: actions.reconcileResult,
        withdrawnBecause: actions.withdrawnBecause,
        changedFields: actions.changedFields,
        payload: actions.payload,
      })
      .from(actions)
      .where(eq(actions.runId, card.run.id))
      .orderBy(asc(actions.seq)),
    auditTrailForTicket({ db: input.db, ticketId: input.ticketId }),
  ]);
  const settlements = new Map<string, Settlement>();
  for (const entry of trail) {
    if (entry.kind !== "action_state" || entry.actor !== "operator" || entry.fromState !== "unknown") continue;
    if (!entry.actionId || !entry.operator) continue;
    settlements.set(entry.actionId, { by: entry.operator.name, at: entry.at, happened: entry.toState === "succeeded" });
  }
  return { card, actions: rows, settlements };
}
