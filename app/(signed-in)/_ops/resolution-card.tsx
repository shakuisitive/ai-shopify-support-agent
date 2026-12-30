import type { ResolutionRow } from "../../../src/ops/figures";
import { RESOLUTION_LABELS, resolutionBlock } from "../../../src/ops/resolution-text";
import { ReportCard } from "./report-card";

/** Each row's colour, as the dashboard's stacked bar draws it. No Resolution has no bar segment. */
const DOT: Record<ResolutionRow, string> = {
  auto_resolved: "bg-sky-500",
  approved: "bg-emerald-500",
  edited: "bg-indigo-500",
  operator_handled: "bg-rose-500",
  still_open: "bg-slate-400",
  no_resolution: "bg-slate-200",
};

/** How the Tickets were handled: the auto-resolve headline, the share handed off, and a row per Resolution. */
export function ResolutionCard({ resolution }: { resolution: Record<ResolutionRow, number> }) {
  const block = resolutionBlock(resolution);
  return (
    <ReportCard title="Resolution">
      <div className="mt-3 flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <div>
          <span className="text-2xl font-semibold tracking-tight tabular-nums">{block.autoResolved.percent}</span>{" "}
          <span className="text-sm text-slate-600">{RESOLUTION_LABELS.autoResolved}</span>{" "}
          <span className="text-sm text-slate-500 tabular-nums">
            ({block.autoResolved.count}) · {block.stillOpen} {RESOLUTION_LABELS.stillOpen}
          </span>
        </div>
        <div>
          <span className="text-lg font-semibold tabular-nums">{block.handedOff.percent}</span>{" "}
          <span className="text-sm text-slate-600">{RESOLUTION_LABELS.handedOff}</span>{" "}
          <span className="text-sm text-slate-500 tabular-nums">({block.handedOff.count})</span>
        </div>
      </div>
      <table className="mt-4 w-full text-sm">
        <thead className="sr-only">
          <tr>
            <th scope="col">{RESOLUTION_LABELS.rowHeader}</th>
            <th scope="col">{RESOLUTION_LABELS.countHeader}</th>
            <th scope="col">{RESOLUTION_LABELS.shareHeader}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {block.rows.map((r) => (
            <tr key={r.row}>
              <th scope="row" className="py-1.5 text-left font-normal text-slate-700">
                <span aria-hidden className={`mr-2 inline-block size-2 rounded-full ${DOT[r.row]}`} />
                {r.label}
              </th>
              <td className="py-1.5 text-right tabular-nums">{r.count.toLocaleString("en-US")}</td>
              <td className="w-16 py-1.5 text-right text-slate-500 tabular-nums">{r.percent}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-slate-500">
        Shares are of every Ticket that arrived, open ones included. Handed off means Approved, Edited or Operator-handled.
        {resolution.no_resolution > 0 ? " No Resolution: answered or closed with nothing sent and no decision." : ""}
      </p>
    </ReportCard>
  );
}
