import { describe, expect, it } from "vitest";
import {
  calendarDaysBetween,
  isInsideRefundWindow,
  isOrderOlderThanLookupWindow,
  isTrackingStale,
  isWithinRepeatedContactWindow,
  inStoreZone,
} from "./dates";

const ZONE = "America/New_York";

/** An instant from a store-local wall clock time, so the table rows read as calendar days. */
const local = (dateTime: string) => Temporal.ZonedDateTime.from(`${dateTime}[${ZONE}]`).toInstant().toString();
const clock = (dateTime: string) => new Date(local(dateTime));

// The March change is on 2026-03-08 and the November change on 2026-11-01. Each "now" sits after one,
// and the rows span it, so a millisecond-based count would be off by one hour (and fail on day edges).
const MARCH = { now: clock("2026-03-15T10:00:00"), label: "across the March change" };
const NOVEMBER = { now: clock("2026-11-08T10:00:00"), label: "across the November change" };

/** Calendar day `n` days back from each clock, written out as literals. */
const daysBack: Record<string, Record<number, string>> = {
  march: { 7: "2026-03-08", 8: "2026-03-07", 29: "2026-02-14", 30: "2026-02-13", 31: "2026-02-12", 59: "2026-01-15", 60: "2026-01-14", 61: "2026-01-13" },
  november: { 7: "2026-11-01", 8: "2026-10-31", 29: "2026-10-10", 30: "2026-10-09", 31: "2026-10-08", 59: "2026-09-10", 60: "2026-09-09", 61: "2026-09-08" },
};
const scenarios = [
  { ...MARCH, key: "march" },
  { ...NOVEMBER, key: "november" },
];

describe("calendarDaysBetween", () => {
  it("is 0 for two instants on the same store day", () => {
    const from = inStoreZone(local("2026-03-10T00:05:00"), ZONE);
    const to = inStoreZone(local("2026-03-10T23:55:00"), ZONE);
    expect(calendarDaysBetween(from, to)).toBe(0);
  });

  it("counts a 23-hour spring-forward day as one day", () => {
    const from = inStoreZone(local("2026-03-08T00:30:00"), ZONE);
    const to = inStoreZone(local("2026-03-09T00:30:00"), ZONE);
    expect(calendarDaysBetween(from, to)).toBe(1);
  });

  it("counts a 25-hour fall-back day as one day", () => {
    const from = inStoreZone(local("2026-11-01T00:30:00"), ZONE);
    const to = inStoreZone(local("2026-11-02T00:30:00"), ZONE);
    expect(calendarDaysBetween(from, to)).toBe(1);
  });

  it("is negative when the second instant is earlier", () => {
    const from = inStoreZone(local("2026-03-10T12:00:00"), ZONE);
    const to = inStoreZone(local("2026-03-07T12:00:00"), ZONE);
    expect(calendarDaysBetween(from, to)).toBe(-3);
  });

  it("puts a late-evening instant on the store's day, not UTC's", () => {
    // 23:30 on 9 March in New York is already 10 March in UTC.
    const evening = inStoreZone("2026-03-10T03:30:00Z", ZONE);
    const noon = inStoreZone(local("2026-03-10T12:00:00"), ZONE);
    expect(calendarDaysBetween(evening, noon)).toBe(1);
  });

  it("puts an early-morning instant on the store's day, not UTC's", () => {
    // In a zone ahead of UTC: 05:30 on 10 March in Auckland is still 9 March in UTC.
    const early = inStoreZone("2026-03-09T16:30:00Z", "Pacific/Auckland");
    const previousDay = inStoreZone("2026-03-09T09:00:00Z", "Pacific/Auckland"); // 22:00 on 9 March in Auckland
    expect(calendarDaysBetween(previousDay, early)).toBe(1);
  });
});

describe.each(scenarios)("date rules $label", ({ now, key }) => {
  const at = (n: number) => local(`${daysBack[key]![n]}T10:00:00`);

  describe("isInsideRefundWindow (30 days, day 0 is the delivery day)", () => {
    it.each([
      [29, true],
      [30, true],
      [31, false],
    ])("delivered %i days ago -> inside is %s", (n, expected) => {
      expect(isInsideRefundWindow([at(n)], now, ZONE, 30)).toBe(expected);
    });

    it("counts from the latest delivery when a fulfillment was delivered later", () => {
      expect(isInsideRefundWindow([at(31), at(30)], now, ZONE, 30)).toBe(true);
      expect(isInsideRefundWindow([at(31), at(61)], now, ZONE, 30)).toBe(false);
    });

    it("is inside on the delivery day itself (day 0)", () => {
      expect(isInsideRefundWindow([now.toISOString()], now, ZONE, 30)).toBe(true);
    });

    it("is not inside when nothing was delivered", () => {
      expect(isInsideRefundWindow([], now, ZONE, 30)).toBe(false);
    });
  });

  describe("isOrderOlderThanLookupWindow (strictly more than 60 days by processedAt)", () => {
    it.each([
      [59, false],
      [60, false],
      [61, true],
    ])("processed %i days ago -> older is %s", (n, expected) => {
      expect(isOrderOlderThanLookupWindow(at(n), now, ZONE, 60)).toBe(expected);
    });
  });

  describe("isTrackingStale (strictly more than 7 days since the latest event)", () => {
    const withEvents = (...days: number[]) => ({ createdAt: at(61), events: days.map((d) => ({ happenedAt: at(d) })) });

    it.each([
      [7, false],
      [8, true],
    ])("latest event %i days ago -> stale is %s", (n, expected) => {
      expect(isTrackingStale(withEvents(n), now, ZONE, 7)).toBe(expected);
    });

    it("uses the latest event, not the first", () => {
      expect(isTrackingStale(withEvents(30, 7), now, ZONE, 7)).toBe(false);
    });

    it.each([
      [7, false],
      [8, true],
    ])("with no events, fulfillment created %i days ago -> stale is %s", (n, expected) => {
      expect(isTrackingStale({ createdAt: at(n), events: [] }, now, ZONE, 7)).toBe(expected);
    });
  });

  describe("isWithinRepeatedContactWindow (looks back 7 calendar days)", () => {
    it.each([
      [7, true],
      [8, false],
    ])("another Ticket opened %i days ago (day 7 inclusive) -> within is %s", (n, expected) => {
      expect(isWithinRepeatedContactWindow(at(n), now, ZONE, 7)).toBe(expected);
    });

    it("includes a Ticket opened today", () => {
      expect(isWithinRepeatedContactWindow(now.toISOString(), now, ZONE, 7)).toBe(true);
    });
  });
});

describe("rules use the store's calendar day, not UTC's", () => {
  const now = clock("2026-03-15T00:10:00");

  it("treats a delivery at 23:30 local on day 30 as inside the window", () => {
    // 2026-02-13 23:30 in New York is 2026-02-14 04:30 UTC: UTC would call it day 29, local is day 30.
    expect(isInsideRefundWindow([local("2026-02-13T23:30:00")], now, ZONE, 30)).toBe(true);
  });

  it("treats a delivery at 23:30 local on day 31 as outside the window", () => {
    // 2026-02-12 23:30 in New York is 2026-02-13 04:30 UTC: UTC would call it day 30 (inside).
    expect(isInsideRefundWindow([local("2026-02-12T23:30:00")], now, ZONE, 30)).toBe(false);
  });

  it("does not age a fresh early-morning order into the next day", () => {
    // 00:10 local on 15 March is 04:10 UTC on 15 March (EDT): same day on both clocks, so 0 days back.
    expect(isOrderOlderThanLookupWindow(now.toISOString(), now, ZONE, 0)).toBe(false);
  });
});

describe("day 7 and day 8 when the clock change falls between the two instants", () => {
  // Spring: now is 10 March, so 7 and 8 days back are 3 and 2 March, before the 8 March change.
  // Autumn: now is 4 November, so 7 and 8 days back are 28 and 27 October, before the 1 November change.
  const cases = [
    { label: "spring", now: clock("2026-03-10T10:00:00"), seven: "2026-03-03", eight: "2026-03-02" },
    { label: "autumn", now: clock("2026-11-04T10:00:00"), seven: "2026-10-28", eight: "2026-10-27" },
  ];

  it.each(cases)("$label: stale tracking is false at day 7 and true at day 8", ({ now, seven, eight }) => {
    const at = (d: string) => ({ createdAt: local(`${d}T10:00:00`), events: [] });
    expect(isTrackingStale(at(seven), now, ZONE, 7)).toBe(false);
    expect(isTrackingStale(at(eight), now, ZONE, 7)).toBe(true);
  });

  it.each(cases)("$label: repeated contact is within at day 7 and outside at day 8", ({ now, seven, eight }) => {
    expect(isWithinRepeatedContactWindow(local(`${seven}T10:00:00`), now, ZONE, 7)).toBe(true);
    expect(isWithinRepeatedContactWindow(local(`${eight}T10:00:00`), now, ZONE, 7)).toBe(false);
  });
});

describe("late-evening instants use the store day for every rule", () => {
  const now = clock("2026-03-15T00:10:00");

  it("order processed at 23:30 local on day 60 is not older than 60 days", () => {
    // 2026-01-14 23:30 in New York is 2026-01-15 04:30 UTC (day 59 in UTC).
    expect(isOrderOlderThanLookupWindow(local("2026-01-14T23:30:00"), now, ZONE, 60)).toBe(false);
  });

  it("order processed at 23:30 local on day 61 is older than 60 days", () => {
    // 2026-01-13 23:30 in New York is 2026-01-14 04:30 UTC (day 60 in UTC).
    expect(isOrderOlderThanLookupWindow(local("2026-01-13T23:30:00"), now, ZONE, 60)).toBe(true);
  });

  it("tracking last updated at 23:30 local on day 8 is stale", () => {
    // 2026-03-07 23:30 in New York is 2026-03-08 04:30 UTC (day 7 in UTC).
    expect(isTrackingStale({ createdAt: local("2026-03-07T23:30:00"), events: [] }, now, ZONE, 7)).toBe(true);
  });

  it("a Ticket opened at 23:30 local on day 8 is outside the repeated contact window", () => {
    expect(isWithinRepeatedContactWindow(local("2026-03-07T23:30:00"), now, ZONE, 7)).toBe(false);
  });
});
