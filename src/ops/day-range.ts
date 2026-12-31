import type { TimeRange } from "../db/time-range";

/**
 * Calendar days in the store timezone, for the reports. Days are measured on zoned values and
 * never as 86,400,000 ms, so a DST day runs its real 23 or 25 hours. The clock is passed in.
 */

/** A half-open instant range with both ends set: `from` inclusive, `to` exclusive. */
export type DayRange = Required<TimeRange>;

const startOf = (date: Temporal.PlainDate, timeZone: string): Date =>
  new Date(date.toZonedDateTime({ timeZone }).epochMilliseconds);

/** A calendar day (`YYYY-MM-DD`) in the store timezone: from its start to the start of the next day. */
export function dayRange(date: string, timeZone: string): DayRange {
  const day = Temporal.PlainDate.from(date);
  return { from: startOf(day, timeZone), to: startOf(day.add({ days: 1 }), timeZone) };
}

/** The calendar day (`YYYY-MM-DD`) an instant falls on in the store timezone. */
export function dayOf(instant: Date, timeZone: string): string {
  return Temporal.Instant.fromEpochMilliseconds(instant.getTime()).toZonedDateTimeISO(timeZone).toPlainDate().toString();
}

/** Today's date (`YYYY-MM-DD`) in the store timezone. */
export const todayIn = (now: Date, timeZone: string): string => dayOf(now, timeZone);

/** The calendar day before or after `date`, `YYYY-MM-DD`. */
export function shiftDay(date: string, days: number): string {
  return Temporal.PlainDate.from(date).add({ days }).toString();
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The day a report asks for: a `YYYY-MM-DD` up to today in the store timezone, or today when none
 * is given. Null for anything else (another format, a day that doesn't exist, a future day, the
 * parameter given twice), so the page can refuse it rather than show an empty report.
 */
export function parseReportDate(param: string | string[] | undefined, now: Date, timeZone: string): string | null {
  const today = todayIn(now, timeZone);
  if (param === undefined || param === "") return today;
  if (typeof param !== "string" || !DATE_ONLY.test(param)) return null;
  let date: Temporal.PlainDate;
  try {
    date = Temporal.PlainDate.from(param, { overflow: "reject" });
  } catch {
    return null;
  }
  return Temporal.PlainDate.compare(date, Temporal.PlainDate.from(today)) > 0 ? null : date.toString();
}

/** The dashboard's ranges: today, the last 7 or 30 calendar days ending today, or every day. */
export const RANGE_PRESETS = ["today", "7d", "30d", "all"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

/** How many calendar days each preset covers, today included; null for no lower bound. */
export const PRESET_DAYS: Readonly<Record<RangePreset, number | null>> = { today: 1, "7d": 7, "30d": 30, all: null };

/**
 * A preset as an instant range over whole calendar days in the store timezone. Every range ends
 * at the start of tomorrow; All time has no start, so it covers every Ticket there is.
 */
export function presetRange(preset: RangePreset, now: Date, timeZone: string): TimeRange & { to: Date } {
  const today = Temporal.PlainDate.from(todayIn(now, timeZone));
  const to = startOf(today.add({ days: 1 }), timeZone);
  const days = PRESET_DAYS[preset];
  return days === null ? { to } : { from: startOf(today.subtract({ days: days - 1 }), timeZone), to };
}

/** The most days the dashboard draws a bar for, so a long range stays readable. */
export const MAX_BAR_DAYS = 90;

/**
 * The calendar days (`YYYY-MM-DD`, oldest first) the dashboard draws a bar for: every day of the
 * preset ending today, at most the last {@link MAX_BAR_DAYS}, so All time draws only those.
 */
export function barDays(preset: RangePreset, now: Date, timeZone: string): string[] {
  const today = Temporal.PlainDate.from(todayIn(now, timeZone));
  const count = Math.min(PRESET_DAYS[preset] ?? MAX_BAR_DAYS, MAX_BAR_DAYS);
  return Array.from({ length: count }, (_, i) => today.subtract({ days: count - 1 - i }).toString());
}
