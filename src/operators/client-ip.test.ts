import { describe, expect, it } from "vitest";
import { clientIp } from "./client-ip";

describe("clientIp", () => {
  it("uses the socket IP and ignores X-Forwarded-For entirely when the proxy isn't trusted", () => {
    expect(clientIp({ socketIp: "198.51.100.4", forwardedFor: "203.0.113.9", trustProxy: false })).toBe(
      "198.51.100.4",
    );
  });

  it("takes the rightmost X-Forwarded-For entry behind a trusted proxy, ignoring a spoofed leftmost one", () => {
    expect(
      clientIp({ socketIp: "10.0.0.2", forwardedFor: "1.2.3.4, 203.0.113.9", trustProxy: true }),
    ).toBe("203.0.113.9");
  });

  it("falls back to the socket IP behind a trusted proxy when the header is missing or blank", () => {
    for (const forwardedFor of [null, "", " , "]) {
      expect(clientIp({ socketIp: "10.0.0.2", forwardedFor, trustProxy: true })).toBe("10.0.0.2");
    }
  });
});
