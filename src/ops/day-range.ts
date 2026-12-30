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

/** Today's date (`YYYY-MM-DD`) in the store timezone. */
export function todayIn(now: Date, timeZone: string): string {
  return Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone).toPlainDate().toString();
}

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
