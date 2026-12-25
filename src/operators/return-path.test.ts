import { describe, expect, it } from "vitest";
import { safeReturnPath, signInPathFor } from "./return-path";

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

describe("signInPathFor", () => {
  it("carries the asked-for path, with its query, as next", () => {
    expect(signInPathFor("/tickets/42?x=1")).toBe("/sign-in?next=%2Ftickets%2F42%3Fx%3D1");
  });

  it("leaves next off for home", () => {
    expect(signInPathFor("/")).toBe("/sign-in");
  });

  it("leaves next off for a path that would leave this site", () => {
    expect(signInPathFor("//evil.example")).toBe("/sign-in");
    expect(signInPathFor("")).toBe("/sign-in");
  });
});
