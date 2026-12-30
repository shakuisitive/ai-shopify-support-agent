import { printedCost, type Cost } from "../shared/cost";
import type { CostFigures } from "./figures";

export interface CostBlock {
  total: Cost;
  /** Null when there are no Tickets to divide by; the page shows "—". */
  perTicket: Cost | null;
  /** Null when no Run called the model; the page shows "—". */
  perRun: Cost | null;
  /** What the per-Run mean is over: "over N Runs that called the model". */
  perRunBase: string;
  withdrawn: Cost;
  /** Cache reads as a whole percentage of input, or "—" with no input. */
  cachedShare: string;
  /** What the cached share is over: "of N input tokens". */
  cachedBase: string;
}

const countText = (n: number) => n.toLocaleString("en-US");

/**
 * What the cohort's Tickets cost, in the report's words. Every amount goes through the shared cost
 * formatter, with the exact stored micro-dollars for its hover; nothing is priced here.
 */
export function costBlock(cost: CostFigures): CostBlock {
  const runs = cost.runsWithModelCalls;
  return {
    total: printedCost(cost.totalMicros),
    perTicket: cost.perTicketMicros === null ? null : printedCost(cost.perTicketMicros),
    perRun: cost.perRunMicros === null ? null : printedCost(cost.perRunMicros),
    perRunBase: runs === 0 ? "no Run called the model" : `over ${countText(runs)} ${runs === 1 ? "Run" : "Runs"} that called the model`,
    withdrawn: printedCost(cost.withdrawnMicros),
    cachedShare: cost.inputTokens === 0 ? "—" : `${Math.round(cost.cachedInputShare * 100)}%`,
    cachedBase: cost.inputTokens === 0 ? "no input tokens" : `of ${countText(cost.inputTokens)} input ${cost.inputTokens === 1 ? "token" : "tokens"}`,
  };
}
