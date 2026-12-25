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
