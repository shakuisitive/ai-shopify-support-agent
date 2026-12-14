import type { DayOffset } from "../evals/orders";

/**
 * The instant `offset.daysAgo` calendar days before `now` in `timeZone`, as UTC ISO text without
 * milliseconds. Calendar arithmetic, never milliseconds, so the wall-clock time survives a DST change.
 */
export function instantDaysAgo(now: Date, timeZone: string, offset: DayOffset): string {
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone);
  const day = local.subtract({ days: offset.daysAgo });
  const moved = offset.time === undefined ? day : day.withPlainTime(Temporal.PlainTime.from(offset.time));
  return moved.toInstant().toString({ smallestUnit: "second" });
}
