import { describe, expect, it } from "vitest";
import { DEFAULT_TRACE_RETENTION_DAYS, traceLikelyExpired } from "./trace-retention";

const STARTED = new Date("2026-12-01T12:00:00.000Z");
const after = (ms: number) => new Date(STARTED.getTime() + ms);
const DAY = 86_400_000;

describe("traceLikelyExpired", () => {
  it("keeps traces for 7 days unless told otherwise", () => {
    expect(DEFAULT_TRACE_RETENTION_DAYS).toBe(7);
  });

  it.each([
    { age: "0 ms", now: STARTED, retentionDays: 7, expired: false },
    { age: "7 days less 1 ms", now: after(7 * DAY - 1), retentionDays: 7, expired: false },
    { age: "exactly 7 days", now: after(7 * DAY), retentionDays: 7, expired: false },
    { age: "7 days and 1 ms", now: after(7 * DAY + 1), retentionDays: 7, expired: true },
    { age: "30 days", now: after(30 * DAY), retentionDays: 7, expired: true },
    { age: "exactly 1 day", now: after(1 * DAY), retentionDays: 1, expired: false },
    { age: "1 day and 1 ms", now: after(1 * DAY + 1), retentionDays: 1, expired: true },
    { age: "29 days", now: after(29 * DAY), retentionDays: 30, expired: false },
    { age: "31 days", now: after(31 * DAY), retentionDays: 30, expired: true },
  ])("a Run $age old under $retentionDays days of retention: expired $expired", ({ now, retentionDays, expired }) => {
    expect(traceLikelyExpired({ startedAt: STARTED, now, retentionDays })).toBe(expired);
  });

  it("uses 7 days when no retention is given", () => {
    expect(traceLikelyExpired({ startedAt: STARTED, now: after(7 * DAY) })).toBe(false);
    expect(traceLikelyExpired({ startedAt: STARTED, now: after(7 * DAY + 1) })).toBe(true);
  });
});
