import { createHash, randomBytes } from "node:crypto";
import { eq, lte, or } from "drizzle-orm";
import type { Db } from "../db/db";
import { operators, operatorSessions } from "../db/schema";
import { normaliseEmail } from "./operators";
import { hashPassword, verifyPassword, type PasswordHashing } from "./password";

const HOUR_MS = 60 * 60 * 1000;
const IDLE_WRITE_INTERVAL_MS = 60 * 1000;

/** How long a sign-in session lasts in total from sign-in, and without any request. */
export type SignInSessionLifetimes = { absoluteHours: number; idleHours: number };

/** The cookie outlives no sign-in session: its Max-Age is the absolute lifetime. */
export function signInCookieMaxAgeSeconds(lifetimes: SignInSessionLifetimes): number {
  return (lifetimes.absoluteHours * HOUR_MS) / 1000;
}

function hoursAfter(from: Date, hours: number): Date {
  return new Date(from.getTime() + hours * HOUR_MS);
}

export type SignedInOperator = { id: string; name: string; email: string };

/** One failure shape with no reason, so no caller can show a different message. */
export type SignInResult = { ok: true; operator: SignedInOperator; token: string; expiresAt: Date } | { ok: false };

// Made once per set of hashing costs, with the same costs real passwords use.
const dummyHashes = new Map<string, Promise<string>>();

function dummyHash(hashing: PasswordHashing = {}): Promise<string> {
  const key = JSON.stringify(hashing);
  let hash = dummyHashes.get(key);
  if (!hash) {
    hash = hashPassword(randomSecret(), hashing);
    dummyHashes.set(key, hash);
  }
  return hash;
}

/** 32 bytes from the platform CSPRNG, base64url encoded. */
function randomSecret(): string {
  return randomBytes(32).toString("base64url");
}

function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export async function signIn(input: {
  db: Db;
  email: string;
  password: string;
  ip: string;
  now: Date;
  lifetimes: SignInSessionLifetimes;
  hashing?: PasswordHashing;
}): Promise<SignInResult> {
  const { db, now } = input;
  // Pruned here rather than by a scheduler: every attempt clears out sign-in sessions that already ended.
  await db
    .delete(operatorSessions)
    .where(or(lte(operatorSessions.absoluteExpiresAt, now), lte(operatorSessions.idleExpiresAt, now)));
  const [operator] = await db
    .select({
      id: operators.id,
      name: operators.name,
      email: operators.email,
      active: operators.active,
      passwordHash: operators.passwordHash,
    })
    .from(operators)
    .where(eq(operators.email, normaliseEmail(input.email)));
  if (!operator || !operator.active) {
    // Same hashing work as a wrong password, so timing doesn't reveal which emails are Operators.
    await verifyPassword(await dummyHash(input.hashing), input.password);
    return { ok: false };
  }
  if (!(await verifyPassword(operator.passwordHash, input.password))) return { ok: false };

  const token = randomSecret();
  const expiresAt = hoursAfter(now, input.lifetimes.absoluteHours);
  await db.transaction(async (tx) => {
    await tx.insert(operatorSessions).values({
      operatorId: operator.id,
      tokenHash: hashToken(token),
      createdAt: now,
      absoluteExpiresAt: expiresAt,
      idleExpiresAt: hoursAfter(now, input.lifetimes.idleHours),
      lastSeenAt: now,
    });
    await tx.update(operators).set({ lastSignInAt: now }).where(eq(operators.id, operator.id));
  });
  return { ok: true, operator: { id: operator.id, name: operator.name, email: operator.email }, token, expiresAt };
}

export type SignedInLookup = { operator: SignedInOperator; signInSessionId: string };

/** Who a sign-in session token belongs to, or null when it belongs to no one. */
export async function findSignedInOperator(input: {
  db: Db;
  token: string;
  now: Date;
  lifetimes: SignInSessionLifetimes;
}): Promise<SignedInLookup | null> {
  const [row] = await input.db
    .select({
      signInSessionId: operatorSessions.id,
      id: operators.id,
      name: operators.name,
      email: operators.email,
      absoluteExpiresAt: operatorSessions.absoluteExpiresAt,
      idleExpiresAt: operatorSessions.idleExpiresAt,
      lastSeenAt: operatorSessions.lastSeenAt,
    })
    .from(operatorSessions)
    .innerJoin(operators, eq(operators.id, operatorSessions.operatorId))
    .where(eq(operatorSessions.tokenHash, hashToken(input.token)));
  if (!row) return null;
  if (input.now >= row.absoluteExpiresAt || input.now >= row.idleExpiresAt) {
    await input.db.delete(operatorSessions).where(eq(operatorSessions.id, row.signInSessionId));
    return null;
  }
  // At most one write a minute, so a busy Operator doesn't write on every click.
  if (input.now.getTime() - row.lastSeenAt.getTime() >= IDLE_WRITE_INTERVAL_MS) {
    await input.db
      .update(operatorSessions)
      .set({ lastSeenAt: input.now, idleExpiresAt: hoursAfter(input.now, input.lifetimes.idleHours) })
      .where(eq(operatorSessions.id, row.signInSessionId));
  }
  return { operator: { id: row.id, name: row.name, email: row.email }, signInSessionId: row.signInSessionId };
}

/** Ends the sign-in session behind a token. An unknown or already ended token changes nothing. */
export async function signOut(input: { db: Db; token: string }): Promise<void> {
  await input.db.delete(operatorSessions).where(eq(operatorSessions.tokenHash, hashToken(input.token)));
}
