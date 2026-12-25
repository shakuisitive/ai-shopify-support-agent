import { describe, expect, it } from "vitest";
import { operators } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import {
  createOperator,
  deactivateOperator,
  listOperators,
  operatorCount,
  reactivateOperator,
  resetPassword,
} from "./operators";
import { verifyPassword } from "./password";
import { findSignedInOperator, signIn } from "./sign-in";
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

const lifetimes = { absoluteHours: 168, idleHours: 24 };
const newPassword = "a brand new passphrase";

async function createSam() {
  const result = await create();
  if (!result.ok) throw new Error("could not create the test Operator");
  return result.operator;
}

function signInAs(candidate: string) {
  return signIn({
    db: db(),
    email: "sam@store.example",
    password: candidate,
    ip: "203.0.113.7",
    now,
    lifetimes,
    hashing: TEST_PASSWORD_HASHING,
  });
}

/** Signs Sam in on two browsers and returns both tokens. */
async function signInTwice(): Promise<string[]> {
  const tokens: string[] = [];
  for (let i = 0; i < 2; i++) {
    const result = await signInAs(password);
    if (!result.ok) throw new Error("sign-in should succeed");
    tokens.push(result.token);
  }
  return tokens;
}

async function stillSignedIn(token: string): Promise<boolean> {
  return (await findSignedInOperator({ db: db(), token, now, lifetimes })) !== null;
}

describe("resetPassword", () => {
  it("ends every sign-in session, and the new password works while the old one doesn't", async () => {
    await createSam();
    const tokens = await signInTwice();

    const result = await resetPassword({
      db: db(),
      now,
      email: " Sam@Store.example",
      password: newPassword,
      hashing: TEST_PASSWORD_HASHING,
    });

    expect(result).toEqual({ ok: true });
    for (const token of tokens) expect(await stillSignedIn(token)).toBe(false);
    expect((await signInAs(password)).ok).toBe(false);
    expect((await signInAs(newPassword)).ok).toBe(true);
  });

  it("refuses an email that belongs to no Operator", async () => {
    await createSam();

    expect(
      await resetPassword({ db: db(), now, email: "kim@store.example", password: newPassword, hashing: TEST_PASSWORD_HASHING }),
    ).toEqual({ ok: false, error: "unknown_email" });
  });

  it("refuses a password outside 12 to 128 characters and keeps the old one and the sign-in sessions", async () => {
    await createSam();
    const tokens = await signInTwice();

    expect(
      await resetPassword({ db: db(), now, email: "sam@store.example", password: "elevenchars", hashing: TEST_PASSWORD_HASHING }),
    ).toEqual({ ok: false, error: "password_length" });
    for (const token of tokens) expect(await stillSignedIn(token)).toBe(true);
    expect((await signInAs(password)).ok).toBe(true);
  });
});

describe("deactivateOperator", () => {
  it("ends every sign-in session, and sign-in then fails with the generic failure", async () => {
    await createSam();
    const tokens = await signInTwice();

    expect(await deactivateOperator({ db: db(), now, email: "SAM@store.example " })).toEqual({ ok: true });

    for (const token of tokens) expect(await stillSignedIn(token)).toBe(false);
    expect(await signInAs(password)).toEqual({ ok: false });
  });

  it("keeps the Operator's row, so past decisions can still name them", async () => {
    const sam = await createSam();

    await deactivateOperator({ db: db(), now, email: "sam@store.example" });

    const rows = await db().select().from(operators);
    expect(rows).toEqual([expect.objectContaining({ id: sam.id, name: "Sam Rivera", active: false, deactivatedAt: now })]);
  });

  it("refuses an email that belongs to no Operator", async () => {
    expect(await deactivateOperator({ db: db(), now, email: "kim@store.example" })).toEqual({
      ok: false,
      error: "unknown_email",
    });
  });
});

describe("reactivateOperator", () => {
  it("lets a deactivated Operator sign in again with their old password", async () => {
    await createSam();
    await deactivateOperator({ db: db(), now, email: "sam@store.example" });

    expect(await reactivateOperator({ db: db(), now, email: " Sam@Store.example" })).toEqual({ ok: true });

    expect((await signInAs(password)).ok).toBe(true);
  });

  it("refuses an email that belongs to no Operator", async () => {
    expect(await reactivateOperator({ db: db(), now, email: "kim@store.example" })).toEqual({
      ok: false,
      error: "unknown_email",
    });
  });
});

describe("listOperators", () => {
  it("lists every Operator, oldest first, with when they last signed in and no password hash", async () => {
    const later = new Date("2026-12-26T09:30:00Z");
    await createSam();
    await createOperator({
      db: db(),
      now: later,
      email: "kim@store.example",
      name: "Kim Lee",
      password,
      hashing: TEST_PASSWORD_HASHING,
    });
    await signInAs(password);
    await deactivateOperator({ db: db(), now: later, email: "kim@store.example" });

    expect(await listOperators({ db: db(), now })).toEqual([
      { email: "sam@store.example", name: "Sam Rivera", active: true, createdAt: now, lastSignInAt: now },
      {
        email: "kim@store.example",
        name: "Kim Lee",
        active: false,
        createdAt: later,
        lastSignInAt: null,
      },
    ]);
  });

  it("lists no one before the first Operator is created", async () => {
    expect(await listOperators({ db: db(), now })).toEqual([]);
  });
});

describe("createOperator checks", () => {
  it.each([[""], ["   "]])("refuses an empty name %j and saves nothing", async (name) => {
    expect(await create({ name })).toEqual({ ok: false, error: "empty_name" });
    expect(await listOperators({ db: db(), now })).toEqual([]);
  });

  it.each([["sam"], ["sam@"], ["@store.example"], ["sam@store"], ["sam rivera@store.example"], ["sam@@store.example"]])(
    "refuses %j, which isn't shaped like an email, and saves nothing",
    async (email) => {
      expect(await create({ email })).toEqual({ ok: false, error: "invalid_email" });
      expect(await listOperators({ db: db(), now })).toEqual([]);
    },
  );

  it("stores the name without surrounding spaces", async () => {
    const result = await create({ name: "  Sam Rivera " });

    expect(result.ok && result.operator.name).toBe("Sam Rivera");
  });
});

describe("operatorCount", () => {
  it("is 0 on a fresh database and 1 after a create", async () => {
    expect(await operatorCount({ db: db() })).toBe(0);

    await create();

    expect(await operatorCount({ db: db() })).toBe(1);
  });
});
