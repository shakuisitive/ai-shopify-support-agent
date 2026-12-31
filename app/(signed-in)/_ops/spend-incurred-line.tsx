import { CostText } from "@/components/cost-text";
import { spendIncurredText, type SpendPeriod } from "../../../src/ops/report-text";
import { printedCost } from "../../../src/shared/cost";

/**
 * Model spend by when the calls were made, whichever day their Tickets arrived: it can be more
 * than nothing on a day with no new Tickets, when older Tickets were run again.
 */
export function SpendIncurredLine({ micros, period }: { micros: number; period: SpendPeriod }) {
  const text = spendIncurredText(period);
  return (
    <p className="text-sm text-slate-600">
      {text.label}: <CostText cost={printedCost(micros)} className="font-medium text-slate-900 tabular-nums" />
      <span className="text-slate-500"> · {text.note}</span>
    </p>
  );
}
