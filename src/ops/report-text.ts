import { shiftDay, todayIn } from "./day-range";

/** The daily report's address: today's with no date, so a bookmark keeps showing today. */
export const dailyReportHref = (date?: string): string =>
  date === undefined ? "/reports/daily" : `/reports/daily?date=${date}`;

/** "America/New_York" as "America/New York". */
export const zoneName = (timeZone: string) => timeZone.replaceAll("_", " ");

/** ICU puts a narrow no-break space before AM/PM; a plain space reads and copies the same everywhere. */
const plainSpaces = (text: string) => text.replace(/[\u202f\u00a0]/g, " ");

/** A calendar date (`YYYY-MM-DD`) in US English words, split into its parts. */
export function calendarDateParts(date: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatPart[] {
  // A calendar date has no instant; read at noon UTC and printed in UTC, it names the same day.
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).formatToParts(new Date(`${date}T12:00:00Z`));
}

/** A calendar date in words: "Wednesday, December 30, 2026". */
export function dayInWords(date: string): string {
  return calendarDateParts(date, { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    .map((part) => part.value)
    .join("");
}

/** The report's heading, stating the cohort rule: "Tickets that arrived on Wednesday, December 30, 2026 (America/New York)". */
export function reportHeading(date: string, timeZone: string): string {
  return `Tickets that arrived on ${dayInWords(date)} (${zoneName(timeZone)})`;
}

/**
 * When the figures were read, in store time. Today's report is still filling, so it says "So far";
 * a past day's gives the date too, since it can change after a reopened Ticket is handled.
 */
export function asOfText(input: { date: string; now: Date; timeZone: string }): string {
  const { now, timeZone } = input;
  const today = todayIn(now, timeZone) === input.date;
  const format = today
    ? new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" })
    : new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const time = plainSpaces(format.format(now));
  return today ? `So far, as of ${time}` : `As of ${time}`;
}

/** What a day with no Tickets shows in place of the six blocks. */
export const EMPTY_DAY_TEXT = "No Tickets arrived on this day.";

/** The span of model-call time a "spend incurred" line covers: the report's day, or a dashboard range. */
export type SpendPeriod = "this day" | "today" | "in these 7 days" | "in these 30 days" | "so far";

/**
 * The line on model spend by when the calls were made, whichever day their Tickets arrived, in two
 * parts: the label before the amount and the note after it.
 */
export const spendIncurredText = (period: SpendPeriod) => ({
  label: `Model spend incurred ${period}`,
  note: `every model call made ${period}, on any Ticket`,
});

/** Links to the day before and the day after; no day after today. */
export function reportDayLinks(input: { date: string; today: string }): { previous: string; next: string | null } {
  return {
    previous: dailyReportHref(shiftDay(input.date, -1)),
    next: input.date === input.today ? null : dailyReportHref(shiftDay(input.date, 1)),
  };
}
