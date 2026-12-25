import { describe, expect, it } from "vitest";
import { clientIp } from "./client-ip";

describe("clientIp", () => {
  it("uses the socket address the start-up hook wrote when the proxy isn't trusted", () => {
    expect(clientIp({ forwardedFor: "198.51.100.4", trustProxy: false })).toBe("198.51.100.4");
  });

  it("ignores a header with more than one entry when the proxy isn't trusted", () => {
    expect(clientIp({ forwardedFor: "203.0.113.9, 198.51.100.4", trustProxy: false })).toBe("unknown");
  });

  it("takes the rightmost X-Forwarded-For entry behind a trusted proxy, ignoring a spoofed leftmost one", () => {
    expect(clientIp({ forwardedFor: "1.2.3.4, 203.0.113.9", trustProxy: true })).toBe("203.0.113.9");
  });

  it("writes an IPv6-mapped IPv4 address as plain IPv4 either way", () => {
    expect(clientIp({ forwardedFor: "::ffff:203.0.113.9", trustProxy: false })).toBe("203.0.113.9");
    expect(clientIp({ forwardedFor: "1.2.3.4, ::ffff:203.0.113.9", trustProxy: true })).toBe("203.0.113.9");
  });

  it("gives 'unknown' for a missing header or anything that isn't an IP, so no client text is stored", () => {
    for (const trustProxy of [false, true]) {
      for (const forwardedFor of [null, "", " , ", "not-an-ip", "1.2.3.4, <script>", "x".repeat(500)]) {
        expect(clientIp({ forwardedFor, trustProxy })).toBe("unknown");
      }
    }
  });
});
