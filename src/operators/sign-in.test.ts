import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { operators, operatorSessions } from "../db/schema";
import { useTestDb } from "../db/testing/test-db";
import { createOperator } from "./operators";
import { findSignedInOperator, signIn, signOut, type SignInSessionLifetimes } from "./sign-in";
import { TEST_PASSWORD_HASHING } from "./testing";

const db = useTestDb();
const now = new Date("2026-12-25T10:00:00Z");
const password = "correct horse battery";
const ip = "203.0.113.7";
const HOUR_MS = 60 * 60 * 1000;
const lifetimes = { absoluteHours: 168, idleHours: 24 };

function hoursOn(hours: number, from: Date = now): Date {
  return new Date(from.getTime() + hours * HOUR_MS);
}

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

function attempt(
  input: { email?: string; password?: string; at?: Date; lifetimes?: SignInSessionLifetimes } = {},
) {
  return signIn({
    lifetimes: input.lifetimes ?? lifetimes,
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
      expiresAt: hoursOn(168),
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

    const found = await findSignedInOperator({ db: db(), lifetimes, token: signedIn.token, now: new Date(now.getTime() + 60_000) });

    expect(found).toEqual({
      operator: { id: sam.id, name: "Sam Rivera", email: "sam@store.example" },
      signInSessionId: row!.id,
    });
  });

  it("finds no one for a token that was never issued", async () => {
    await createSam();
    await attempt();

    expect(await findSignedInOperator({ db: db(), lifetimes, token: "not-a-real-token", now })).toBeNull();
  });
});

describe("sign-in session lifetimes", () => {
  it("reads both lifetimes from settings", async () => {
    await createSam();
    const short = { absoluteHours: 48, idleHours: 8 };

    const signedIn = await attempt({ lifetimes: short });

    if (!signedIn.ok) throw new Error("sign-in should succeed");
    expect(signedIn.expiresAt).toEqual(hoursOn(48));
    const [row] = await db().select().from(operatorSessions);
    expect(row!.absoluteExpiresAt).toEqual(hoursOn(48));
    expect(row!.idleExpiresAt).toEqual(hoursOn(8));
  });

  it("ends a sign-in session after 24 hours without a request", async () => {
    await createSam();
    const signedIn = await attempt();
    if (!signedIn.ok) throw new Error("sign-in should succeed");

    expect(await findSignedInOperator({ db: db(), lifetimes, token: signedIn.token, now: hoursOn(24) })).toBeNull();
    expect(await db().select().from(operatorSessions)).toHaveLength(0);
  });

  it("stays signed in past 24 hours when a request came in at 23 hours", async () => {
    await createSam();
    const signedIn = await attempt();
    if (!signedIn.ok) throw new Error("sign-in should succeed");
    const look = (at: Date) => findSignedInOperator({ db: db(), lifetimes, token: signedIn.token, now: at });

    expect(await look(hoursOn(23))).not.toBeNull();
    expect(await look(hoursOn(46))).not.toBeNull();
    expect(await look(hoursOn(70))).toBeNull();
  });

  it("ends 7 days after sign-in however active the Operator is, while a newer sign-in session stays", async () => {
    await createSam();
    const old = await attempt();
    const fresh = await attempt({ at: hoursOn(1) });
    if (!old.ok || !fresh.ok) throw new Error("both sign-ins should succeed");
    for (let hours = 12; hours < 168; hours += 12) {
      expect(await findSignedInOperator({ db: db(), lifetimes, token: old.token, now: hoursOn(hours) })).not.toBeNull();
      await findSignedInOperator({ db: db(), lifetimes, token: fresh.token, now: hoursOn(hours) });
    }

    expect(await findSignedInOperator({ db: db(), lifetimes, token: old.token, now: hoursOn(168) })).toBeNull();
    expect(await db().select().from(operatorSessions)).toHaveLength(1);
    expect(await findSignedInOperator({ db: db(), lifetimes, token: fresh.token, now: hoursOn(168) })).not.toBeNull();
  });

  it("doesn't write the idle expiry again within a minute of the last write", async () => {
    await createSam();
    const signedIn = await attempt();
    if (!signedIn.ok) throw new Error("sign-in should succeed");
    const look = (at: Date) => findSignedInOperator({ db: db(), lifetimes, token: signedIn.token, now: at });

    expect(await look(new Date(now.getTime() + 59_000))).not.toBeNull();

    // The request at 59 seconds wrote nothing, so the expiry is still 24 hours after sign-in.
    expect(await look(hoursOn(24))).toBeNull();
  });

  it("writes the idle expiry again once a minute has passed", async () => {
    await createSam();
    const signedIn = await attempt();
    if (!signedIn.ok) throw new Error("sign-in should succeed");
    const look = (at: Date) => findSignedInOperator({ db: db(), lifetimes, token: signedIn.token, now: at });

    expect(await look(new Date(now.getTime() + 60_000))).not.toBeNull();

    expect(await look(hoursOn(24))).not.toBeNull();
  });
});

describe("signOut", () => {
  it("ends only its own sign-in session and leaves the Operator's other browsers signed in", async () => {
    await createSam();
    const laptop = await attempt();
    const phone = await attempt();
    if (!laptop.ok || !phone.ok) throw new Error("both sign-ins should succeed");

    await signOut({ db: db(), token: laptop.token });

    const later = hoursOn(1);
    expect(await findSignedInOperator({ db: db(), lifetimes, token: laptop.token, now: later })).toBeNull();
    expect(await findSignedInOperator({ db: db(), lifetimes, token: phone.token, now: later })).not.toBeNull();
  });

  it("does nothing for a token that was never issued", async () => {
    await createSam();
    const signedIn = await attempt();
    if (!signedIn.ok) throw new Error("sign-in should succeed");

    await signOut({ db: db(), token: "not-a-real-token" });

    expect(await findSignedInOperator({ db: db(), lifetimes, token: signedIn.token, now })).not.toBeNull();
  });

  it("does nothing for a token whose sign-in session already ended", async () => {
    await createSam();
    const signedIn = await attempt();
    if (!signedIn.ok) throw new Error("sign-in should succeed");
    await signOut({ db: db(), token: signedIn.token });

    await expect(signOut({ db: db(), token: signedIn.token })).resolves.toBeUndefined();
  });
});

describe("pruning ended sign-in sessions", () => {
  it("removes every expired sign-in session on any sign-in attempt, even a failed one, and keeps live ones", async () => {
    await createSam();
    const idleOut = await attempt();
    const pastSevenDays = await attempt({ at: hoursOn(-150) });
    const live = await attempt({ at: hoursOn(2) });
    if (!idleOut.ok || !pastSevenDays.ok || !live.ok) throw new Error("all sign-ins should succeed");
    // Kept active, so only its 7 days run out (at 18 hours), not its idle time.
    for (let hours = -130; hours <= 10; hours += 20) {
      await findSignedInOperator({ db: db(), lifetimes, token: pastSevenDays.token, now: hoursOn(hours) });
    }

    expect(await attempt({ password: "wrong horse battery", at: hoursOn(25) })).toEqual({ ok: false });

    const remaining = await db().select().from(operatorSessions);
    expect(remaining).toHaveLength(1);
    expect(await findSignedInOperator({ db: db(), lifetimes, token: live.token, now: hoursOn(25) })).not.toBeNull();
  });
});
