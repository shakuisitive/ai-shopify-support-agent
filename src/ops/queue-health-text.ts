import { reasonText } from "../inbox/reason-text";
import type { StatusReasonCode } from "../inbox/status";
import type { SpendCapStatus } from "../ledger/spend";
import { costTitle, formatCost } from "../shared/cost";
import { countText } from "./count-text";

/** The strip's words; the queue names, Reason codes and Action state words are the ones Operators already see. */
export const QUEUE_HEALTH_LABELS = {
  title: "Right now",
  needsYouByReason: "Why they need you",
  unknownActions: "Actions",
  oldestWaiting: "Oldest plan waiting",
  noPlanWaiting: "No plan waiting",
  inbox: "Inbox",
  spend: "Model spend, all time",
  dailyReport: "Open today's daily report",
} as const;

/**
 * Where spend stands against the cap: no cap set, under 80% of it, at 80% or more (amber), or past
 * it (rose), when the worker escalates instead of calling the model.
 */
export type SpendLevel = "no_cap" | "under" | "near" | "past";

/** All-time spend against the cap as the strip prints it: "$0.0124 of $1.00", or "No spending limit set". */
export function spendLine(spend: SpendCapStatus): { text: string; title: string; level: SpendLevel } {
  const { spentMicros, capMicros } = spend;
  if (capMicros === null) return { text: "No spending limit set", title: `${costTitle(spentMicros)} spent, no cap`, level: "no_cap" };
  // Compared in whole micro-dollars, so no float error decides the 80% line.
  const level: SpendLevel = spentMicros > capMicros ? "past" : spentMicros * 5 >= capMicros * 4 ? "near" : "under";
  return {
    text: `${formatCost(spentMicros)} of ${formatCost(capMicros)}`,
    title: `${costTitle(spentMicros)} spent of a ${capMicros.toLocaleString("en-US")} micro-dollar cap`,
    level,
  };
}

/** The Needs you Tickets by reason, in the Ticket list's words, in the order given; a code with no words shows as itself. */
export function needsYouRows(rows: readonly { code: StatusReasonCode; count: number }[]): { code: StatusReasonCode; label: string; count: string }[] {
  return rows.map((row) => ({ code: row.code, label: reasonText(row.code) ?? row.code, count: countText(row.count) }));
}
