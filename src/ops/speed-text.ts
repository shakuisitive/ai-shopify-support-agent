import { countText, plural } from "./count-text";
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

/** The names of the two waits, shared by the page and the copied Markdown. */
export const SPEED_LABELS = { title: "Speed", median: "Median first reply", p90: "90th percentile" } as const;

const waitText = (ms: number | null) => (ms === null ? "—" : durationText(ms));

/** How long customers waited for a first reply, in the report's words. */
export function speedBlock(speed: Speed): SpeedBlock {
  return {
    median: waitText(speed.medianMs),
    p90: waitText(speed.p90Ms),
    repliedLine:
      speed.replied === 0
        ? "no Ticket has a reply yet"
        : `over ${plural(speed.replied, "Ticket", "Tickets")} with a reply`,
    awaitingLine: `${countText(speed.awaitingFirstReply)} awaiting first reply`,
    closedLine: `${countText(speed.closedWithoutReply)} closed without a reply`,
  };
}
