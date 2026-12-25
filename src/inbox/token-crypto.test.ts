import { describe, expect, it } from "vitest";
import { decryptRefreshToken, encryptRefreshToken } from "./token-crypto";

const key = Buffer.alloc(32, 1);
const otherKey = Buffer.alloc(32, 2);
const token = "fake-refresh-token-for-tests";

describe("refresh token encryption", () => {
  it("decrypts what it encrypted, and never stores the token in the clear", () => {
    const stored = encryptRefreshToken(token, key);
    expect(stored.toString("utf8")).not.toContain(token);
    expect(stored.toString("latin1")).not.toContain(token);
    expect(decryptRefreshToken(stored, key)).toBe(token);
  });

  it("uses a fresh nonce for every write", () => {
    const first = encryptRefreshToken(token, key);
    const second = encryptRefreshToken(token, key);
    expect(first.equals(second)).toBe(false);
    expect(first.subarray(0, 12).equals(second.subarray(0, 12))).toBe(false);
  });

  it("fails closed with a wrong key", () => {
    expect(decryptRefreshToken(encryptRefreshToken(token, key), otherKey)).toBeNull();
  });

  it("fails closed when any byte was changed", () => {
    const stored = encryptRefreshToken(token, key);
    for (let i = 0; i < stored.length; i++) {
      const tampered = Buffer.from(stored);
      tampered[i]! ^= 0x01;
      expect(decryptRefreshToken(tampered, key)).toBeNull();
    }
  });

  it("fails closed on data too short to hold a nonce and tag", () => {
    expect(decryptRefreshToken(Buffer.alloc(10), key)).toBeNull();
    expect(decryptRefreshToken(Buffer.alloc(0), key)).toBeNull();
  });
});
