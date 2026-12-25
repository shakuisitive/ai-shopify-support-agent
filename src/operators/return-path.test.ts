import { describe, expect, it } from "vitest";
import { safeReturnPath } from "./return-path";

describe("safeReturnPath", () => {
  it("keeps a path on this site, with its query", () => {
    expect(safeReturnPath("/tickets/42?x=1")).toBe("/tickets/42?x=1");
  });

  it.each([
    ["a protocol-relative URL", "//evil.example"],
    ["an absolute URL", "https://evil.example"],
    ["a backslash browsers read as a second slash", "/\\evil.example"],
    ["a tab browsers drop to leave two slashes", "/\t/evil.example"],
    ["a newline browsers drop to leave two slashes", "/\n/evil.example"],
    ["a script URL", "javascript:alert(1)"],
    ["empty input", ""],
  ])("sends %s home", (_case, raw) => {
    expect(safeReturnPath(raw)).toBe("/");
  });
});
