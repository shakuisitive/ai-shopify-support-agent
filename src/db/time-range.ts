import { and, gte, lt, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

/** A half-open time range: `from` inclusive, `to` exclusive; either end may be left open. */
export interface TimeRange {
  from?: Date;
  to?: Date;
}

/** `column` falls inside the range; undefined (no condition) when both ends are open. */
export function inTimeRange(column: AnyPgColumn, range: TimeRange): SQL | undefined {
  return and(
    range.from === undefined ? undefined : gte(column, range.from),
    range.to === undefined ? undefined : lt(column, range.to),
  );
}
