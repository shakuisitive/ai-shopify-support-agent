import { durationText } from "./duration";
import type { Speed } from "./figures";

export interface SpeedBlock {
  /** The median wait, or "—" when no Ticket has a reply. */
  median: string;
  /** The 90th-percentile wait, or "—" when no Ticket has a reply. */
  p90: string;
  /** What the two waits are over. */
  repliedLine: string;
  awaitingLine: string;
  closedLine: string;
}

const waitText = (ms: number | null) => (ms === null ? "—" : durationText(ms));

/** How long customers waited for a first reply, in the report's words. */
export function speedBlock(speed: Speed): SpeedBlock {
  return {
    median: waitText(speed.medianMs),
    p90: waitText(speed.p90Ms),
    repliedLine:
      speed.replied === 0
        ? "no Ticket has a reply yet"
        : `over ${speed.replied.toLocaleString("en-US")} ${speed.replied === 1 ? "Ticket" : "Tickets"} with a reply`,
    awaitingLine: `${speed.awaitingFirstReply.toLocaleString("en-US")} awaiting first reply`,
    closedLine: `${speed.closedWithoutReply.toLocaleString("en-US")} closed without a reply`,
  };
}
