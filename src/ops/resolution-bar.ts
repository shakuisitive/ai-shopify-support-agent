import { countText, plural } from "./count-text";
import { MAX_BAR_DAYS, type RangePreset } from "./day-range";
import type { DayResolution, ResolutionRow } from "./figures";
import { calendarDateParts, dailyReportHref, dayInWords } from "./report-text";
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

/** The chart's words. */
export const BAR_LABELS = {
  title: "Tickets per day by Resolution",
  allTimeNote: `Bars show the last ${MAX_BAR_DAYS} days only; the blocks below cover every Ticket.`,
} as const;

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

const total = (counts: Record<ResolutionRow, number>) => ROW_ORDER.reduce((sum, row) => sum + counts[row], 0);

/** "Mar 4". */
const shortDay = (date: string) =>
  calendarDateParts(date, { month: "short", day: "numeric" })
    .map((part) => part.value)
    .join("");

/** "Sunday, March 8, 2026: 4 Tickets · 1 Auto-resolved · 3 Still open". */
function barTitle(day: DayResolution): string {
  const rows = ROW_ORDER.filter((row) => day.resolution[row] > 0).map((row) => `${countText(day.resolution[row])} ${ROW_LABELS[row]}`);
  return [`${dayInWords(day.date)}: ${plural(total(day.resolution), "Ticket", "Tickets")}`, ...rows].join(" · ");
}

/** The dashboard's stacked bar chart, from the per-day series: bars, legend, axis ends and note. */
export function resolutionChart(perDay: readonly DayResolution[], preset: RangePreset): ResolutionChart {
  const tallest = Math.max(0, ...perDay.map((day) => total(day.resolution)));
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
    lastDay: last && last !== first ? shortDay(last.date) : null,
    note: preset === "all" ? BAR_LABELS.allTimeNote : null,
  };
}
