import Link from "next/link";
import { countText } from "../../../src/ops/count-text";
import type { ResolutionChart } from "../../../src/ops/resolution-bar";
import { BAR_LABELS } from "../../../src/ops/resolution-bar-text";
import { ReportCard } from "./report-card";
import { RESOLUTION_COLOUR } from "./resolution-colour";

/**
 * One stacked bar per day, drawn with plain CSS: each bar is a link to that day's report, its
 * segments stacked bottom up in the report's row order, its counts in the hover title. A legend
 * with each row's total sits underneath.
 */
export function ResolutionBarChart({ chart }: { chart: ResolutionChart }) {
  return (
    <ReportCard title={BAR_LABELS.title}>
      <div className="mt-3 flex h-40 items-end gap-px border-b border-slate-300">
        {chart.bars.map((bar) => (
          <Link
            key={bar.date}
            href={bar.href}
            title={bar.title}
            aria-label={bar.title}
            className="flex h-full max-w-12 min-w-0 flex-1 flex-col-reverse rounded-t-sm hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-indigo-600"
          >
            {bar.segments.map((segment) => (
              <span key={segment.row} className={`block w-full shrink-0 ${RESOLUTION_COLOUR[segment.row]}`} style={{ height: `${segment.heightPercent}%` }} />
            ))}
          </Link>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-slate-500">
        <span>{chart.firstDay}</span>
        {chart.lastDay ? <span>{chart.lastDay}</span> : null}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
        {chart.legend.map((entry) => (
          <li key={entry.row} className="flex items-center">
            <span aria-hidden className={`mr-1.5 inline-block size-2.5 rounded-sm ${RESOLUTION_COLOUR[entry.row]}`} />
            {entry.label} <span className="ml-1 text-slate-500 tabular-nums">{countText(entry.count)}</span>
          </li>
        ))}
      </ul>
      {chart.note ? <p className="mt-2 text-xs text-slate-500">{chart.note}</p> : null}
    </ReportCard>
  );
}
