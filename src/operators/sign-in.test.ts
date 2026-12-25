import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { operators, operatorSessions } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { createOperator } from "./operators";
import { findSignedInOperator, signIn } from "./sign-in";
import { TEST_PASSWORD_HASHING } from "./testing";

const db = useTestDb();
const now = new Date("2026-12-25T10:00:00Z");
const password = "correct horse battery";
const ip = "203.0.113.7";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

async function createSam() {
  const result = await createOperator({
    db: db(),
    now,
    email: "sam@store.example",
    name: "Sam Rivera",
    password,
    hashing: TEST_PASSWORD_HASHING,
  });
  if (!result.ok) throw new Error("could not create the test Operator");
  return result.operator;
}

function attempt(input: { email?: string; password?: string; at?: Date } = {}) {
  return signIn({
    db: db(),
    email: input.email ?? "sam@store.example",
    password: input.password ?? password,
    ip,
    now: input.at ?? now,
    hashing: TEST_PASSWORD_HASHING,
  });
}

describe("signIn", () => {
  it("signs in with the right email and password and gives a token that lasts 7 days", async () => {
    const sam = await createSam();

    const result = await attempt();

    expect(result).toEqual({
      ok: true,
      operator: { id: sam.id, name: "Sam Rivera", email: "sam@store.example" },
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: new Date(now.getTime() + SEVEN_DAYS_MS),
    });
  });

  it("ignores the email's case and surrounding whitespace", async () => {
    await createSam();

    expect((await attempt({ email: "  SAM@Store.Example " })).ok).toBe(true);
  });

  it("makes a new token on every sign-in, stores only its hash and records when it happened", async () => {
    await createSam();
    const later = new Date(now.getTime() + 60_000);

    const first = await attempt();
    const second = await attempt({ at: later });

    if (!first.ok || !second.ok) throw new Error("both sign-ins should succeed");
    expect(first.token).not.toBe(second.token);
    const stored = await db().select().from(operatorSessions);
    expect(stored).toHaveLength(2);
    const tableText = JSON.stringify(stored) + stored.map((row) => row.tokenHash.toString("latin1")).join("");
    for (const token of [first.token, second.token]) {
      expect(tableText).not.toContain(token);
      expect(tableText).not.toContain(Buffer.from(token, "base64url").toString("latin1"));
    }
    const [sam] = await db().select().from(operators);
    expect(sam!.lastSignInAt).toEqual(later);
  });

  it.each([
    ["a wrong password", { password: "wrong horse battery" }],
    ["an email with no Operator", { email: "nobody@store.example" }],
  ])("gives the one failure for %s and starts no sign-in session", async (_label, details) => {
    await createSam();

    expect(await attempt(details)).toEqual({ ok: false });
    expect(await db().select().from(operatorSessions)).toHaveLength(0);
  });

  it("gives the same failure to a deactivated Operator with the right password", async () => {
    await createSam();
    await db()
      .update(operators)
      .set({ active: false, deactivatedAt: now })
      .where(eq(operators.email, "sam@store.example"));

    expect(await attempt()).toEqual({ ok: false });
    expect(await db().select().from(operatorSessions)).toHaveLength(0);
  });
});

describe("findSignedInOperator", () => {
  it("finds the Operator and the sign-in session behind a token", async () => {
    const sam = await createSam();
    const signedIn = await attempt();
    if (!signedIn.ok) throw new Error("sign-in should succeed");
    const [row] = await db().select().from(operatorSessions);

    const found = await findSignedInOperator({ db: db(), token: signedIn.token, now: new Date(now.getTime() + 60_000) });

    expect(found).toEqual({
      operator: { id: sam.id, name: "Sam Rivera", email: "sam@store.example" },
      signInSessionId: row!.id,
    });
  });

  it("finds no one for a token that was never issued", async () => {
    await createSam();
    await attempt();

    expect(await findSignedInOperator({ db: db(), token: "not-a-real-token", now })).toBeNull();
  });
});

describe("a sign-in session past its 7 days", () => {
  it("counts as signed out and is removed, while a newer one stays", async () => {
    await createSam();
    const old = await attempt();
    const fresh = await attempt({ at: new Date(now.getTime() + 60_000) });
    if (!old.ok || !fresh.ok) throw new Error("both sign-ins should succeed");
    const sevenDaysOn = new Date(now.getTime() + SEVEN_DAYS_MS);

    expect(await findSignedInOperator({ db: db(), token: old.token, now: sevenDaysOn })).toBeNull();
    expect(await db().select().from(operatorSessions)).toHaveLength(1);
    expect(await findSignedInOperator({ db: db(), token: fresh.token, now: sevenDaysOn })).not.toBeNull();
  });
});
