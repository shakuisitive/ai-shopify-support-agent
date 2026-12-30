import type { Volume } from "../../../src/ops/figures";
import { VOLUME_LABELS } from "../../../src/ops/volume-text";
import { ReportCard, Stat } from "./report-card";

/** How much came in: the Tickets, the customer Messages they hold and the agent's Runs on them. */
export function VolumeCard({ volume }: { volume: Volume }) {
  return (
    <ReportCard title={VOLUME_LABELS.title}>
      <div className="mt-3 grid grid-cols-3 gap-4">
        {VOLUME_LABELS.figures.map((figure) => (
          <Stat key={figure.key} value={volume[figure.key]} one={figure.one} many={figure.many} />
        ))}
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Messages and Runs on these Tickets, whenever they happened. Runs include retries and ones that ended in an error.
      </p>
    </ReportCard>
  );
}
