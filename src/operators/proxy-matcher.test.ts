import { describe, expect, it } from "vitest";
import { config } from "../../proxy";

/** Whether a path goes through the sign-in shortcut, reading the matcher as the whole path. */
const guarded = (path: string) => config.matcher.some((pattern) => new RegExp(`^${pattern}$`).test(path));

describe("proxy matcher", () => {
  it.each(["/", "/tickets/abc", "/dashboard", "/reports/daily?date=2026-12-30", "/settings/inbox", "/icons"])(
    "sends %s through the sign-in shortcut",
    (path) => {
      expect(guarded(path)).toBe(true);
    },
  );

  it.each(["/sign-in", "/api/health", "/favicon.ico", "/icon.svg", "/_next/static/chunk.js"])(
    "lets %s through without a sign-in cookie, so the sign-in page still gets its icon",
    (path) => {
      expect(guarded(path)).toBe(false);
    },
  );
});
