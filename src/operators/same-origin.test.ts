import { describe, expect, it } from "vitest";
import { isSameOrigin } from "./same-origin";

describe("isSameOrigin", () => {
  it("accepts an Origin whose host matches the Host header", () => {
    expect(isSameOrigin({ origin: "https://inbox.example", host: "inbox.example" })).toBe(true);
    expect(isSameOrigin({ origin: "http://localhost:3000", host: "localhost:3000" })).toBe(true);
  });

  it.each([
    ["a different host", "https://evil.example", "inbox.example"],
    ["a subdomain of the host", "https://evil.inbox.example", "inbox.example"],
    ["a different port", "http://localhost:4000", "localhost:3000"],
    ["a missing Origin", null, "inbox.example"],
    ["an opaque Origin", "null", "inbox.example"],
    ["a malformed Origin", "not a url", "inbox.example"],
    ["a missing Host", "https://inbox.example", null],
  ])("refuses %s", (_case, origin, host) => {
    expect(isSameOrigin({ origin, host })).toBe(false);
  });
});
