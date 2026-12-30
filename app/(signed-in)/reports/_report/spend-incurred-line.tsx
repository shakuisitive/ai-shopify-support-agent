import { CostText } from "@/components/cost-text";
import { printedCost } from "../../../../src/shared/cost";

/**
 * Model spend by when the calls were made, whichever day their Tickets arrived: it can be more
 * than nothing on a day with no new Tickets, when older Tickets were run again.
 */
export function SpendIncurredLine({ micros, period }: { micros: number; period: "this day" }) {
  return (
    <p className="text-sm text-slate-600">
      Model spend incurred {period}: <CostText cost={printedCost(micros)} className="font-medium text-slate-900 tabular-nums" />
      <span className="text-slate-500"> · every model call made {period}, on any Ticket</span>
    </p>
  );
}
