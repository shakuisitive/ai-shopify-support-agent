import type { HandoffReason } from "../../../src/ops/figures";
import { WHY_HANDED_OFF_LABELS, whyHandedOffRows } from "../../../src/ops/why-handed-off-text";
import { ReportCard } from "./report-card";

/** Why a person was needed: the handed-off Tickets' reasons in plain words, most Tickets first. */
export function WhyHandedOffCard({ reasons }: { reasons: readonly HandoffReason[] }) {
  const rows = whyHandedOffRows(reasons);
  return (
    <ReportCard title={WHY_HANDED_OFF_LABELS.title}>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">{WHY_HANDED_OFF_LABELS.none}</p>
      ) : (
        <>
          <table className="mt-3 w-full text-sm">
            <thead className="sr-only">
              <tr>
                <th scope="col">{WHY_HANDED_OFF_LABELS.rowHeader}</th>
                <th scope="col">{WHY_HANDED_OFF_LABELS.countHeader}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.code}>
                  <th scope="row" className="py-1.5 text-left font-normal text-slate-700" title={r.code}>
                    {r.label}
                  </th>
                  <td className="py-1.5 text-right tabular-nums">
                    {r.tickets.toLocaleString("en-US")} <span className="text-slate-500">{r.tickets === 1 ? "Ticket" : "Tickets"}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-xs text-slate-500">
            Each reason counts once per handed-off Ticket; a Ticket can have several, so the counts can add up to more than the
            Tickets handed off. Reasons from plans that were withdrawn are left out.
          </p>
        </>
      )}
    </ReportCard>
  );
}
