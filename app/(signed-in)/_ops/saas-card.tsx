import { CostText } from "@/components/cost-text";
import type { SaasComparison } from "../../../src/ops/figures";
import { SAAS_FEE_LABEL, SAAS_OUR_LABEL, saasBlock } from "../../../src/ops/saas-text";
import { Amount } from "./amount";
import { ReportCard } from "./report-card";

const TITLE = "Against a fee per auto-resolved Ticket";

/**
 * What a support SaaS tool charging per auto-resolved Ticket would have billed for these Tickets,
 * beside what the model cost for all of them. Shown only when a fee is set in config.
 */
export function SaasCard({ saas }: { saas: SaasComparison }) {
  const block = saasBlock(saas);
  if (block.kind === "nothing_to_compare") {
    return (
      <ReportCard title={TITLE}>
        <p className="mt-2 text-sm text-slate-600">{block.message}</p>
        <p className="mt-2 text-xs text-slate-500">
          <CostText cost={block.fee} className="tabular-nums" /> per auto-resolved Ticket · {SAAS_FEE_LABEL}
        </p>
      </ReportCard>
    );
  }
  return (
    <ReportCard title={TITLE}>
      <div className="mt-3 grid grid-cols-2 gap-4">
        <Amount cost={block.saas} label="at the assumed fee" note={`${block.saasBase} · ${SAAS_FEE_LABEL}`} />
        <Amount cost={block.ours} label="model spend on all these Tickets, handed-off ones included" note={SAAS_OUR_LABEL} />
      </div>
      <p className="mt-3 text-sm font-medium text-slate-700">{block.difference}</p>
    </ReportCard>
  );
}
