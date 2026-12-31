import { countText, plural } from "./count-text";
import { MAX_BAR_DAYS } from "./day-range";
import type { DayResolution, ResolutionRow } from "./figures";
import { calendarDateParts, dayInWords } from "./report-text";
import { ROW_LABELS, ROW_ORDER } from "./resolution-text";

/** The dashboard bar chart's words. */
export const BAR_LABELS = {
  title: "Tickets per day by Resolution",
  allTimeNote: `The bars and their counts cover the last ${MAX_BAR_DAYS} days only; the blocks below cover every Ticket.`,
} as const;

/** A day's Tickets over every row. */
export const dayTotal = (counts: Record<ResolutionRow, number>): number => ROW_ORDER.reduce((sum, row) => sum + counts[row], 0);

/** A day under the bars: "Mar 4". */
export const shortDay = (date: string): string =>
  calendarDateParts(date, { month: "short", day: "numeric" })
    .map((part) => part.value)
    .join("");

/** A bar's hover title: "Sunday, March 8, 2026: 4 Tickets · 1 Auto-resolved · 3 Still open". */
export function barTitle(day: DayResolution): string {
  const rows = ROW_ORDER.filter((row) => day.resolution[row] > 0).map((row) => `${countText(day.resolution[row])} ${ROW_LABELS[row]}`);
  return [`${dayInWords(day.date)}: ${plural(dayTotal(day.resolution), "Ticket", "Tickets")}`, ...rows].join(" · ");
}
