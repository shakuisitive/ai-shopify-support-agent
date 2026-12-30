import { CostText } from "@/components/cost-text";
import type { SaasComparison } from "../../../src/ops/figures";
import { SAAS_FEE_LABEL, SAAS_OUR_LABEL, saasBlock } from "../../../src/ops/saas-text";
import { ReportCard } from "./report-card";

const figureClass = "text-2xl font-semibold tracking-tight tabular-nums";
const TITLE = "Against a per-resolution fee";

/**
 * What a support SaaS tool charging per resolution would have billed for these Tickets, beside what
 * the model cost for all of them. Shown only when a fee is set in config.
 */
export function SaasCard({ saas }: { saas: SaasComparison }) {
  const block = saasBlock(saas);
  if (block.kind === "nothing_to_compare") {
    return (
      <ReportCard title={TITLE}>
        <p className="mt-2 text-sm text-slate-600">{block.message}</p>
        <p className="mt-2 text-xs text-slate-500">
          <CostText cost={block.fee} className="tabular-nums" /> per resolution · {SAAS_FEE_LABEL}
        </p>
      </ReportCard>
    );
  }
  return (
    <ReportCard title={TITLE}>
      <div className="mt-3 grid grid-cols-2 gap-4">
        <div>
          <div className={figureClass}>
            <CostText cost={block.saas} />
          </div>
          <div className="text-xs text-slate-500">at a per-resolution fee</div>
          <div className="text-xs text-slate-400 tabular-nums">
            {block.saasBase} · {SAAS_FEE_LABEL}
          </div>
        </div>
        <div>
          <div className={figureClass}>
            <CostText cost={block.ours} />
          </div>
          <div className="text-xs text-slate-500">model spend on all these Tickets, handed-off ones included</div>
          <div className="text-xs text-slate-400">{SAAS_OUR_LABEL}</div>
        </div>
      </div>
      <p className="mt-3 text-sm font-medium text-slate-700">{block.difference}</p>
    </ReportCard>
  );
}
