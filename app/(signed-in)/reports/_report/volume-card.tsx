import type { Volume } from "../../../../src/ops/figures";
import { ReportCard, Stat } from "./report-card";

/** How much came in: the Tickets, the customer Messages they hold and the agent's Runs on them. */
export function VolumeCard({ volume }: { volume: Volume }) {
  return (
    <ReportCard title="Volume">
      <div className="mt-3 grid grid-cols-3 gap-4">
        <Stat value={volume.tickets} label={volume.tickets === 1 ? "Ticket in" : "Tickets in"} />
        <Stat value={volume.inboundMessages} label={volume.inboundMessages === 1 ? "customer message" : "customer messages"} />
        <Stat value={volume.runs} label={volume.runs === 1 ? "agent Run" : "agent Runs"} />
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Messages and Runs on these Tickets, whenever they happened. Runs include retries and ones that ended in an error.
      </p>
    </ReportCard>
  );
}
