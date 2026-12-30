import { ACTIONS_LABELS, actionsBlock } from "../../../src/ops/actions-text";
import type { Actions } from "../../../src/ops/figures";
import { ReportCard } from "./report-card";

/** What the Tickets' Actions came to, one row per state, and how often the Operator edited a reply they approved. */
export function ActionsCard({ actions }: { actions: Actions }) {
  const block = actionsBlock(actions);
  return (
    <ReportCard title={ACTIONS_LABELS.title}>
      <table className="mt-3 w-full text-sm">
        <thead className="sr-only">
          <tr>
            <th scope="col">{ACTIONS_LABELS.rowHeader}</th>
            <th scope="col">{ACTIONS_LABELS.countHeader}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {block.rows.map((r) => {
            // An unclear change is never overlooked: unknown stands out whenever there is one.
            const unclear = r.row === "unknown" && actions.byState.unknown > 0;
            return (
              <tr key={r.row} className={unclear ? "font-semibold text-rose-700" : undefined}>
                <th scope="row" className={`py-1.5 text-left ${unclear ? "" : "font-normal text-slate-700"}`}>
                  {r.label}
                </th>
                <td className="py-1.5 text-right tabular-nums">{r.count}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200">
            <th scope="row" className="pt-1.5 text-left font-normal text-slate-500">
              {ACTIONS_LABELS.total}
            </th>
            <td className="pt-1.5 text-right text-slate-500 tabular-nums">{block.total}</td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-3 text-sm text-slate-700 tabular-nums">
        <span className="text-slate-500">{ACTIONS_LABELS.editRate}:</span> {block.editRate}
      </p>
      <p className="mt-3 text-xs text-slate-500">
        Each reply and order change is one Action, a retried reply counted as its own. In progress means waiting for approval,
        approved and queued, or running. Replies edited: of the plans you approved, those you approved with your own wording.
      </p>
    </ReportCard>
  );
}
