import { CostText } from "@/components/cost-text";
import type { Cost } from "../../../src/shared/cost";

/** One amount with its label underneath and an optional note, "—" when there is nothing to divide by. */
export function Amount({ cost, label, note }: { cost: Cost | null; label: string; note?: string }) {
  return (
    <div>
      <div className="text-2xl font-semibold tracking-tight tabular-nums">{cost ? <CostText cost={cost} /> : "—"}</div>
      <div className="text-xs text-slate-500">{label}</div>
      {note ? <div className="text-xs text-slate-400 tabular-nums">{note}</div> : null}
    </div>
  );
}
