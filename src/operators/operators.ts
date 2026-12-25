import { asc, DrizzleQueryError, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { operators, operatorSessions } from "../db/schema";
import { hashPassword, passwordLengthOk, type PasswordHashing } from "./password";

export type Operator = { id: string; email: string; name: string; active: boolean; createdAt: Date };

export type CreateOperatorError = "duplicate_email" | "password_length" | "invalid_email" | "empty_name";

export type CreateOperatorResult = { ok: true; operator: Operator } | { ok: false; error: CreateOperatorError };

/** Trimmed and lowercased, both when stored and when looked up. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Shaped like an email: one @, no spaces, and a dot in the domain. Whether it receives mail is never checked. */
export function looksLikeEmail(normalised: string): boolean {
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(normalised);
}

export async function createOperator(input: {
  db: Db;
  now: Date;
  email: string;
  name: string;
  password: string;
  hashing?: PasswordHashing;
}): Promise<CreateOperatorResult> {
  const email = normaliseEmail(input.email);
  const name = input.name.trim();
  if (!looksLikeEmail(email)) return { ok: false, error: "invalid_email" };
  if (name === "") return { ok: false, error: "empty_name" };
  if (!passwordLengthOk(input.password)) return { ok: false, error: "password_length" };

  const passwordHash = await hashPassword(input.password, input.hashing);
  const [row] = await input.db
    .insert(operators)
    .values({ email, name, passwordHash, createdAt: input.now })
    .onConflictDoNothing({ target: operators.email })
    .returning({
      id: operators.id,
      email: operators.email,
      name: operators.name,
      active: operators.active,
      createdAt: operators.createdAt,
    });
  if (!row) return { ok: false, error: "duplicate_email" };
  return { ok: true, operator: row };
}

export type ResetPasswordError = "unknown_email" | "password_length";

export type ResetPasswordResult = { ok: true } | { ok: false; error: ResetPasswordError };

/** Sets a new password and ends every sign-in session the Operator has, in one transaction. */
export async function resetPassword(input: {
  db: Db;
  now: Date;
  email: string;
  password: string;
  hashing?: PasswordHashing;
}): Promise<ResetPasswordResult> {
  if (!passwordLengthOk(input.password)) return { ok: false, error: "password_length" };

  const passwordHash = await hashPassword(input.password, input.hashing);
  return updateAndEndSignInSessions(input.db, input.email, { passwordHash });
}

export type ChangeOperatorResult = { ok: true } | { ok: false; error: "unknown_email" };

/**
 * Blocks sign-in and ends every sign-in session the Operator has, in one transaction, so an open
 * browser is signed out on its next request. The row stays: Operators are never deleted.
 */
export async function deactivateOperator(input: { db: Db; now: Date; email: string }): Promise<ChangeOperatorResult> {
  return updateAndEndSignInSessions(input.db, input.email, { active: false, deactivatedAt: input.now });
}

/** Lets a deactivated Operator sign in again. Only the active flag changes; their old password still works. */
export async function reactivateOperator(input: { db: Db; now: Date; email: string }): Promise<ChangeOperatorResult> {
  const [row] = await updateByEmail(input.db, input.email, { active: true });
  return row ? { ok: true } : { ok: false, error: "unknown_email" };
}

/** How many Operators exist, active or not. 0 means a fresh install where no one can sign in yet. */
export async function operatorCount(input: { db: Db }): Promise<number> {
  return input.db.$count(operators);
}

/** What `list` shows about an Operator. Never the password hash. */
export type OperatorListing = {
  email: string;
  name: string;
  active: boolean;
  createdAt: Date;
  lastSignInAt: Date | null;
};

/** Every Operator, active or not, oldest first. */
export async function listOperators(input: { db: Db; now: Date }): Promise<OperatorListing[]> {
  return input.db
    .select({
      email: operators.email,
      name: operators.name,
      active: operators.active,
      createdAt: operators.createdAt,
      lastSignInAt: operators.lastSignInAt,
    })
    .from(operators)
    .orderBy(asc(operators.createdAt), asc(operators.email));
}

type OperatorChange = Partial<Pick<typeof operators.$inferInsert, "passwordHash" | "active" | "deactivatedAt">>;

function updateByEmail(db: Db | Transaction, email: string, change: OperatorChange) {
  return db
    .update(operators)
    .set(change)
    .where(eq(operators.email, normaliseEmail(email)))
    .returning({ id: operators.id });
}

/** Changes the Operator and deletes all of their sign-in sessions in the same transaction. */
function updateAndEndSignInSessions(db: Db, email: string, change: OperatorChange): Promise<ChangeOperatorResult> {
  return inTransaction(db, async (tx) => {
    const [row] = await updateByEmail(tx, email, change);
    if (!row) return { ok: false, error: "unknown_email" } as const;
    await tx.delete(operatorSessions).where(eq(operatorSessions.operatorId, row.id));
    return { ok: true } as const;
  });
}

type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * A transaction failed in a way drizzle didn't wrap as a query error: opening the connection,
 * BEGIN or COMMIT. Only database work runs inside, so every such failure is the database's.
 */
export class TransactionError extends Error {
  constructor(cause: unknown) {
    super("the database transaction failed", { cause });
    this.name = "TransactionError";
  }
}

async function inTransaction<T>(db: Db, work: (tx: Transaction) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(work);
  } catch (error) {
    if (error instanceof DrizzleQueryError) throw error;
    throw new TransactionError(error);
  }
}
