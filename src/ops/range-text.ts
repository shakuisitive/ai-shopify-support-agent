import { RANGE_PRESETS, shiftDay, todayIn, type RangePreset } from "./day-range";
import { dayInWords, type SpendPeriod, zoneName } from "./report-text";

/** The range buttons' words, in the order they are shown. */
export const RANGE_LABELS: Record<RangePreset, string> = {
  today: "Today",
  "7d": "7 days",
  "30d": "30 days",
  all: "All time",
};

/** The range the dashboard shows when the address names none it knows (or none at all). */
export const DEFAULT_RANGE: RangePreset = "7d";

/** What the range view shows in place of the six blocks when no Ticket arrived in the range. */
export const EMPTY_RANGE_TEXT = "No Tickets arrived in this range.";

/** The dashboard's address for a range, so a view can be shared or reloaded. */
export const dashboardHref = (preset: RangePreset): string => `/dashboard?range=${preset}`;

/** The range named in the address; 7 days for a missing, unknown or repeated value. */
export function parseRangePreset(param: string | string[] | undefined): RangePreset {
  return RANGE_PRESETS.find((preset) => preset === param) ?? DEFAULT_RANGE;
}

/** The range buttons, each linking to its own address, with the one shown marked. */
export function rangeButtons(active: RangePreset): { preset: RangePreset; label: string; href: string; active: boolean }[] {
  return RANGE_PRESETS.map((preset) => ({ preset, label: RANGE_LABELS[preset], href: dashboardHref(preset), active: preset === active }));
}

const RANGE_DAYS: Record<Exclude<RangePreset, "today" | "all">, number> = { "7d": 7, "30d": 30 };

/** A calendar date's parts in words; read at noon UTC and printed in UTC, it names the same day. */
const dateParts = (date: string) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" }).formatToParts(
    new Date(`${date}T12:00:00Z`),
  );
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return { month: part("month"), day: part("day"), year: part("year") };
};

/** "December 24 to 30, 2026", naming a month or year twice only when the span crosses it. */
function spanText(first: string, last: string): string {
  const a = dateParts(first);
  const b = dateParts(last);
  if (a.year !== b.year) return `${a.month} ${a.day}, ${a.year} to ${b.month} ${b.day}, ${b.year}`;
  if (a.month !== b.month) return `${a.month} ${a.day} to ${b.month} ${b.day}, ${b.year}`;
  return `${a.month} ${a.day} to ${b.day}, ${b.year}`;
}

/** The range view's heading, stating the cohort rule and the calendar days it covers in the store timezone. */
export function rangeHeading(preset: RangePreset, now: Date, timeZone: string): string {
  const today = todayIn(now, timeZone);
  if (preset === "today") return `Tickets that arrived today, ${dayInWords(today)} (${zoneName(timeZone)})`;
  if (preset === "all") return `Every Ticket, whenever it arrived, up to today (${zoneName(timeZone)})`;
  const days = RANGE_DAYS[preset];
  return `Tickets that arrived in the last ${days} days, ${spanText(shiftDay(today, 1 - days), today)} (${zoneName(timeZone)})`;
}

const SPEND_PERIOD: Record<RangePreset, SpendPeriod> = {
  today: "today",
  "7d": "in these 7 days",
  "30d": "in these 30 days",
  all: "so far",
};

/** Which model calls the range's "spend incurred" line counts, in words. */
export const rangeSpendPeriod = (preset: RangePreset): SpendPeriod => SPEND_PERIOD[preset];
