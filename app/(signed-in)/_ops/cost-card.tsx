import { CostText } from "@/components/cost-text";
import type { Cost } from "../../../src/shared/cost";
import { costBlock } from "../../../src/ops/cost-text";
import type { CostFigures } from "../../../src/ops/figures";
import { ReportCard } from "./report-card";

const figureClass = "text-2xl font-semibold tracking-tight tabular-nums";

/** One amount with its label underneath, "—" when there is nothing to divide by. */
function Amount({ cost, label, note }: { cost: Cost | null; label: string; note?: string }) {
  return (
    <div>
      <div className={figureClass}>{cost ? <CostText cost={cost} /> : "—"}</div>
      <div className="text-xs text-slate-500">{label}</div>
      {note ? <div className="text-xs text-slate-400 tabular-nums">{note}</div> : null}
    </div>
  );
}

/** What the Tickets cost the model, from the cost stored with each call, whenever their Runs ran. */
export function CostCard({ cost }: { cost: CostFigures }) {
  const block = costBlock(cost);
  return (
    <ReportCard title="Cost">
      <div className="mt-3 grid grid-cols-3 gap-4">
        <Amount cost={block.total} label="model spend on these Tickets" />
        <Amount cost={block.perTicket} label="per Ticket" />
        <Amount cost={block.perRun} label="per Run that called the model" note={block.perRunBase} />
      </div>
      <dl className="mt-4 space-y-1 text-sm text-slate-700">
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-slate-500">Spent on withdrawn plans:</dt>
          <dd>
            <CostText cost={block.withdrawn} className="tabular-nums" />
            <span className="text-slate-500"> · part of the total, on plans withdrawn before anything was done</span>
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-slate-500">Input read from the prompt cache:</dt>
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
