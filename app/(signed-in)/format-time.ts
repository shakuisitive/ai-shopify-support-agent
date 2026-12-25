import { loadEnv } from "../../src/config/env";

/** A Message time in the store's time zone, so times match the store's working day. */
export function formatStoreTime(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: loadEnv().STORE_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** A short time for a list row: the time of day for today, otherwise the date, in the store's time zone. */
export function formatStoreShortTime(date: Date, now: Date): string {
  const timeZone = loadEnv().STORE_TIMEZONE;
  const day = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "short", day: "numeric" });
  if (day.format(date) === day.format(now)) {
    return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(date);
  }
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(date);
}
