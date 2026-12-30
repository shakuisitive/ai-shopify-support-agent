import { describe, expect, it } from "vitest";
import { durationText } from "./duration";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("durationText", () => {
  it.each([
    { ms: 0, expected: "under 1 min", why: "a reply in the same instant" },
    { ms: 59 * SECOND + 999, expected: "under 1 min", why: "just under a minute" },
    { ms: MINUTE, expected: "1 min", why: "exactly a minute" },
    { ms: 2 * MINUTE + 59 * SECOND, expected: "2 min", why: "part minutes are dropped" },
    { ms: 59 * MINUTE + 59 * SECOND, expected: "59 min", why: "just under an hour" },
    { ms: HOUR, expected: "1 h 00 min", why: "exactly an hour, minutes in two digits" },
    { ms: HOUR + 5 * MINUTE, expected: "1 h 05 min", why: "minutes padded to two digits" },
    { ms: 23 * HOUR + 59 * MINUTE + 59 * SECOND, expected: "23 h 59 min", why: "just under a day" },
    { ms: DAY, expected: "1 d 0 h", why: "exactly a day" },
    { ms: 3 * DAY + 4 * HOUR + 59 * MINUTE, expected: "3 d 4 h", why: "part hours are dropped" },
    { ms: 40 * DAY + 23 * HOUR, expected: "40 d 23 h", why: "days never roll up into a bigger unit" },
  ])("$ms ms is $expected: $why", ({ ms, expected }) => {
    expect(durationText(ms)).toBe(expected);
  });
});
