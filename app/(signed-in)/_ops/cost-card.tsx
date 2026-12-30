import { CostText } from "@/components/cost-text";
import { COST_LABELS, costBlock } from "../../../src/ops/cost-text";
import type { CostFigures } from "../../../src/ops/figures";
import { Amount } from "./amount";
import { ReportCard } from "./report-card";

/** What the Tickets cost the model, from the cost stored with each call, whenever their Runs ran. */
export function CostCard({ cost }: { cost: CostFigures }) {
  const block = costBlock(cost);
  return (
    <ReportCard title={COST_LABELS.title}>
      <div className="mt-3 grid grid-cols-3 gap-4">
        <Amount cost={block.total} label={COST_LABELS.total} />
        <Amount cost={block.perTicket} label={COST_LABELS.perTicket} />
        <Amount cost={block.perRun} label={COST_LABELS.perRun} note={block.perRunBase} />
      </div>
      <dl className="mt-4 space-y-1 text-sm text-slate-700">
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-slate-500">{block.withdrawnLabel}:</dt>
          <dd>
            <CostText cost={block.withdrawn} className="tabular-nums" />
            <span className="text-slate-500"> · part of the total, on plans withdrawn before anything was done</span>
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-slate-500">{COST_LABELS.cachedShare}:</dt>
          <dd className="tabular-nums">
            {block.cachedShare} <span className="text-slate-500">{block.cachedBase}</span>
          </dd>
        </div>
      </dl>
      <p className="mt-3 text-xs text-slate-500">
        Every model call on these Tickets, whenever it was made, at the price recorded when it was made. A plan is withdrawn when the
        customer wrote again or the order changed before it ran. Hover an amount for the exact micro-dollars.
      </p>
    </ReportCard>
  );
}
