import type { ResolutionRow } from "./figures";
import { ROW_ORDER } from "./resolution-text";

/** One Resolution row's part of a day's bar. */
export interface BarSegment {
  row: ResolutionRow;
  count: number;
  /** Its height as a share of the chart's height, 0 to 100. */
  heightPercent: number;
}

/**
 * A day's bar, bottom segment first in the report's row order: each row's height is its count over
 * the tallest day's Tickets, so every bar in the chart is drawn to one scale and the tallest fills
 * it. Rows with no Tickets have no segment, No Resolution included.
 */
export function barSegments(counts: Record<ResolutionRow, number>, tallest: number): BarSegment[] {
  if (tallest <= 0) return [];
  return ROW_ORDER.filter((row) => counts[row] > 0).map((row) => ({
    row,
    count: counts[row],
    heightPercent: (counts[row] / tallest) * 100,
  }));
}
