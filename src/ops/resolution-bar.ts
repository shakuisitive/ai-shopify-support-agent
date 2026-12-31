import type { RangePreset } from "./day-range";
import type { DayResolution, ResolutionRow } from "./figures";
import { BAR_LABELS, barTitle, dayTotal, shortDay } from "./resolution-bar-text";
import { dailyReportHref } from "./report-text";
import { ROW_LABELS, ROW_ORDER } from "./resolution-text";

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

export interface ResolutionBar {
  date: string;
  /** That day's report. */
  href: string;
  /** The day and its counts, shown on hover. */
  title: string;
  segments: BarSegment[];
}

export interface LegendEntry {
  row: ResolutionRow;
  label: string;
  count: number;
}

export interface ResolutionChart {
  bars: ResolutionBar[];
  /** Every row's Tickets over the bars' days; No Resolution only when it isn't zero. */
  legend: LegendEntry[];
  /** The first day under the bars, "Mar 4". */
  firstDay: string | null;
  /** The last day, or null when there is only one bar. */
  lastDay: string | null;
  /** Why All time draws fewer days than its blocks cover; null for the other ranges. */
  note: string | null;
}

/** The dashboard's stacked bar chart, from the per-day series: bars, legend, axis ends and note. */
export function resolutionChart(perDay: readonly DayResolution[], preset: RangePreset): ResolutionChart {
  const tallest = Math.max(0, ...perDay.map((day) => dayTotal(day.resolution)));
  const sum = (row: ResolutionRow) => perDay.reduce((n, day) => n + day.resolution[row], 0);
  const first = perDay[0];
  const last = perDay.at(-1);
  return {
    bars: perDay.map((day) => ({
      date: day.date,
      href: dailyReportHref(day.date),
      title: barTitle(day),
      segments: barSegments(day.resolution, tallest),
    })),
    legend: ROW_ORDER.map((row) => ({ row, label: ROW_LABELS[row], count: sum(row) })).filter(
      (entry) => entry.row !== "no_resolution" || entry.count > 0,
    ),
    firstDay: first ? shortDay(first.date) : null,
    lastDay: last && perDay.length > 1 ? shortDay(last.date) : null,
    note: preset === "all" ? BAR_LABELS.allTimeNote : null,
  };
}
