import { describe, expect, it } from "vitest";
import { forwardedForToPass, normaliseIp } from "./forwarded-for.mjs";

describe("forwardedForToPass", () => {
  it("replaces a client-sent header with the socket address when the proxy isn't trusted", () => {
    expect(
      forwardedForToPass({ clientHeader: "1.2.3.4, 5.6.7.8", socketAddress: "198.51.100.4", trustProxy: false }),
    ).toBe("198.51.100.4");
  });

  it("sets the socket address when the client sent no header", () => {
    expect(forwardedForToPass({ clientHeader: undefined, socketAddress: "2001:db8::1", trustProxy: false })).toBe(
      "2001:db8::1",
    );
  });

  it("keeps the header as it arrived behind a trusted proxy", () => {
    expect(
      forwardedForToPass({ clientHeader: "1.2.3.4, 203.0.113.9", socketAddress: "10.0.0.2", trustProxy: true }),
    ).toBe("1.2.3.4, 203.0.113.9");
    expect(forwardedForToPass({ clientHeader: undefined, socketAddress: "10.0.0.2", trustProxy: true })).toBeUndefined();
  });

  it("writes an IPv6-mapped IPv4 socket address as plain IPv4", () => {
    expect(forwardedForToPass({ clientHeader: undefined, socketAddress: "::ffff:203.0.113.7", trustProxy: false })).toBe(
      "203.0.113.7",
    );
  });

  it("drops a client-sent header when the socket address is unknown", () => {
    expect(forwardedForToPass({ clientHeader: "1.2.3.4", socketAddress: undefined, trustProxy: false })).toBeUndefined();
  });
});

describe("normaliseIp", () => {
  it("accepts IPv4 and IPv6, trimmed, and writes IPv6-mapped IPv4 as plain IPv4", () => {
    expect(normaliseIp(" 203.0.113.7 ")).toBe("203.0.113.7");
    expect(normaliseIp("2001:db8::1")).toBe("2001:db8::1");
    expect(normaliseIp("::FFFF:203.0.113.7")).toBe("203.0.113.7");
  });

  it("rejects anything that isn't an IP", () => {
    for (const value of ["", "unknown", "1.2.3.4, 5.6.7.8", "203.0.113.7:8080", "<script>", "x".repeat(500)]) {
      expect(normaliseIp(value)).toBeNull();
    }
  });
});
