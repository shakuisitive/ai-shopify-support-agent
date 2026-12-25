import { describe, expect, it } from "vitest";
import { operators } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { createOperator } from "./operators";
import { verifyPassword } from "./password";
import { TEST_PASSWORD_HASHING } from "./testing";

const db = useTestDb();
const now = new Date("2026-12-25T10:00:00Z");
const password = "correct horse battery";

function create(input: { email?: string; name?: string; password?: string } = {}) {
  return createOperator({
    db: db(),
    now,
    email: input.email ?? "sam@store.example",
    name: input.name ?? "Sam Rivera",
    password: input.password ?? password,
    hashing: TEST_PASSWORD_HASHING,
  });
}

describe("createOperator", () => {
  it("saves an active Operator whose row holds a hash, not the password", async () => {
    const result = await create();

    expect(result).toEqual({
      ok: true,
      operator: { id: expect.any(String), email: "sam@store.example", name: "Sam Rivera", active: true, createdAt: now },
    });
    const rows = await db().select().from(operators);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.passwordHash).not.toContain(password);
    expect(await verifyPassword(rows[0]!.passwordHash, password)).toBe(true);
  });

  it("stores the email trimmed and lowercased", async () => {
    const result = await create({ email: "  Sam@Store.Example " });

    expect(result.ok && result.operator.email).toBe("sam@store.example");
  });

  it("refuses an email that already belongs to an Operator, whatever its case", async () => {
    await create({ email: "sam@store.example" });

    expect(await create({ email: " SAM@Store.example", name: "Someone Else" })).toEqual({
      ok: false,
      error: "duplicate_email",
    });
    expect(await db().select().from(operators)).toHaveLength(1);
  });

  // An emoji is one code point but two UTF-16 units. "e" plus a combining accent is two code
  // points until NFC joins them into one "é".
  it.each([
    ["12 characters", "a".repeat(12)],
    ["128 characters", "a".repeat(128)],
    ["12 emoji", "🔑".repeat(12)],
    ["128 emoji", "🔑".repeat(128)],
    ["128 accented letters typed as two code points each", "e\u0301".repeat(128)],
  ])("accepts a password of %s", async (_label, candidate) => {
    expect((await create({ password: candidate })).ok).toBe(true);
  });

  it.each([
    ["11 characters", "a".repeat(11)],
    ["129 characters", "a".repeat(129)],
    ["11 emoji", "🔑".repeat(11)],
    ["129 emoji", "🔑".repeat(129)],
    ["11 accented letters typed as two code points each", "e\u0301".repeat(11)],
  ])("refuses a password of %s and saves nothing", async (_label, candidate) => {
    expect(await create({ password: candidate })).toEqual({ ok: false, error: "password_length" });
    expect(await db().select().from(operators)).toHaveLength(0);
  });
});
