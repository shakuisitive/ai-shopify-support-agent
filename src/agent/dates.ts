/**
 * Calendar-day arithmetic for every date rule, in the store timezone. Counts whole calendar days on
 * zoned values and never subtracts milliseconds, so a 23- or 25-hour day around a DST change still
 * counts as one day. The clock is passed in, never read.
 */

/** An instant (ISO text or a `Date`) as a zoned value in the store timezone. */
export function inStoreZone(instant: string | Date, timeZone: string): Temporal.ZonedDateTime {
  const parsed =
    typeof instant === "string" ? Temporal.Instant.from(instant) : Temporal.Instant.fromEpochMilliseconds(instant.getTime());
  return parsed.toZonedDateTimeISO(timeZone);
}

/** Whole calendar days from `from`'s day to `to`'s day, both read in `from`'s timezone. Negative when `to` is earlier. */
export function calendarDaysBetween(from: Temporal.ZonedDateTime, to: Temporal.ZonedDateTime): number {
  const toInFromZone = to.withTimeZone(from.timeZoneId);
  return from.toPlainDate().until(toInFromZone.toPlainDate(), { largestUnit: "days" }).days;
}

/** The most recent of a non-empty list of ISO instants. */
const latestOf = (instants: readonly string[]): string => instants.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));

/** Calendar days between a past instant and `now`, in the store timezone. */
const daysAgo = (instant: string, now: Date, timeZone: string): number =>
  calendarDaysBetween(inStoreZone(instant, timeZone), inStoreZone(now, timeZone));

/**
 * Refund window: day 0 is the delivery day and day `windowDays` is still inside, counted from the
 * latest `deliveredAt`. False when nothing was delivered.
 */
export function isInsideRefundWindow(deliveredAts: readonly string[], now: Date, timeZone: string, windowDays: number): boolean {
  if (deliveredAts.length === 0) return false;
  const latest = latestOf(deliveredAts);
  return daysAgo(latest, now, timeZone) <= windowDays;
}

/** An order is too old to look up when it was processed strictly more than `windowDays` calendar days ago. */
export function isOrderOlderThanLookupWindow(processedAt: string, now: Date, timeZone: string, windowDays: number): boolean {
  return daysAgo(processedAt, now, timeZone) > windowDays;
}

/**
 * Tracking is stale when the latest event, or the fulfillment's `createdAt` when it has no events,
 * is strictly more than `staleDays` calendar days ago.
 */
export function isTrackingStale(
  fulfillment: { createdAt: string; events: readonly { happenedAt: string }[] },
  now: Date,
  timeZone: string,
  staleDays: number,
): boolean {
  const times = fulfillment.events.map((e) => e.happenedAt);
  const latest = times.length === 0 ? fulfillment.createdAt : latestOf(times);
  return daysAgo(latest, now, timeZone) > staleDays;
}

/** Another open Ticket counts for repeated contact when it was created at most `lookbackDays` calendar days ago. */
export function isWithinRepeatedContactWindow(ticketCreatedAt: string, now: Date, timeZone: string, lookbackDays: number): boolean {
  return daysAgo(ticketCreatedAt, now, timeZone) <= lookbackDays;
}
