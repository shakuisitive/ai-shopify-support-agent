import type { Route } from "../agent/result";
import type { ModelCallRole } from "../db/schema";
import type { TicketRun } from "../ledger/runs";
import { costTitle, formatCost } from "../shared/cost";
import type { FormatTime } from "./decision-words";
import type { ActionFate } from "./run-history";

const ROLE_TEXT: Record<ModelCallRole, string> = {
  classify: "Classify",
  classify_retry: "Classify retry",
  draft_step: "Draft",
};

const ROUTE_TEXT: Record<Route, string> = { auto: "Auto", approval: "Approval", escalate: "Escalate" };

export type TraceCell =
  | { kind: "link"; url: string; text: string }
  /** Older than Laminar keeps traces: shown greyed, with why. */
  | { kind: "expired"; url: string; text: string; note: string }
  | { kind: "none"; text: string };

/** A stored cost as printed, with the exact micro-dollar amount for its hover title. */
export interface Cost {
  text: string;
  title: string;
}

const cost = (micros: number): Cost => ({ text: formatCost(micros), title: costTitle(micros) });

export interface CostRow {
  id: string;
  heading: string;
  route: Route | null;
  when: string;
  /** What each model-call role cost, in call-role order. */
  roles: { label: string; cost: Cost }[];
  tokens: string;
  cost: Cost;
  trace: TraceCell;
  /** What became of the Run's Actions, in `seq` order; empty for a Run that made none. */
  actions: ActionFate[];
}

export interface CostBreakdown {
  total: Cost;
  /** Oldest first. */
  runs: CostRow[];
}

const count = (n: number) => n.toLocaleString("en-US");

/**
 * The Checks tab's cost and history section: the Ticket's total and, per Run, its Route, cost by
 * role, tokens, cost, trace link and what became of its Actions. Every figure is what the run ledger stored when the Run was recorded.
 */
export function costBreakdown(
  input: { runs: readonly TicketRun[]; totalCostMicros: number },
  view: {
    formatTime: FormatTime;
    retentionDays: number;
    /** What became of each Run's Actions, by Run id, from `ticketRunView`. */
    history?: ReadonlyMap<string, ActionFate[]>;
  },
): CostBreakdown {
  return {
    total: cost(input.totalCostMicros),
    runs: input.runs.map((run, i) => {
      const heading = [`Run ${i + 1}`, run.route ? ROUTE_TEXT[run.route] : "Didn't route"];
      if (run.attempt > 1) heading.push(`attempt ${run.attempt}`);
      if (run.rerunOfRunId !== null) heading.push("re-run");
      const t = run.tokens;
      return {
        id: run.id,
        heading: heading.join(" · "),
        route: run.route,
        when: view.formatTime(run.startedAt),
        roles: run.roles.map((r) => ({
          label: `${ROLE_TEXT[r.role]}${r.calls > 1 ? ` ×${r.calls}` : ""}`,
          cost: cost(r.costMicros),
        })),
        tokens:
          `${count(t.inputUncached + t.inputCacheRead + t.inputCacheWrite)} in (${count(t.inputCacheRead)} cached) · ` +
          `${count(t.outputText + t.outputReasoning)} out`,
        cost: cost(run.costMicros),
        trace: traceCell(run, view.retentionDays),
        actions: view.history?.get(run.id) ?? [],
      };
    }),
  };
}

function traceCell(run: TicketRun, retentionDays: number): TraceCell {
  if (!run.trace) return { kind: "none", text: "No trace recorded" };
  if (!run.trace.traceUrl) return { kind: "none", text: "No trace link" };
  if (!run.traceLikelyExpired) return { kind: "link", url: run.trace.traceUrl, text: "Open trace" };
  const days = retentionDays === 1 ? "1 day" : `${retentionDays} days`;
  return {
    kind: "expired",
    url: run.trace.traceUrl,
    text: "Open trace",
    note: `Laminar keeps traces for ${days}, so this one has probably been deleted.`,
  };
}
