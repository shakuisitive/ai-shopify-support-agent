import type { Speed } from "../../../src/ops/figures";
import { SPEED_LABELS, speedBlock } from "../../../src/ops/speed-text";
import { ReportCard } from "./report-card";

/** How long customers waited for a first reply: the median and p90, and the Tickets left out of them. */
export function SpeedCard({ speed }: { speed: Speed }) {
  const block = speedBlock(speed);
  return (
    <ReportCard title={SPEED_LABELS.title}>
      <dl className="mt-3 grid grid-cols-2 gap-4">
        <div>
          <dt className="text-xs text-slate-500">{SPEED_LABELS.median}</dt>
          <dd className="text-2xl font-semibold tracking-tight tabular-nums">{block.median}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">{SPEED_LABELS.p90}</dt>
          <dd className="text-2xl font-semibold tracking-tight tabular-nums">{block.p90}</dd>
        </div>
      </dl>
      <p className="mt-2 text-sm text-slate-600 tabular-nums">
        {block.repliedLine} · {block.awaitingLine} · {block.closedLine}
      </p>
      <p className="mt-3 text-xs text-slate-500">
        From the customer&apos;s first Message to the first reply, by Gmail&apos;s times, whether the agent replied or a person did
        from Gmail. Wall-clock time, nights and weekends included. Open Tickets with no reply and closed ones with none are
        left out of the times.
      </p>
    </ReportCard>
  );
}
