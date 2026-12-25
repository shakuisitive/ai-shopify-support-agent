import type { Db } from "../db/db";
import { operators } from "../db/schema";
import { hashPassword, passwordLengthOk, type PasswordHashing } from "./password";

export type Operator = { id: string; email: string; name: string; active: boolean; createdAt: Date };

export type CreateOperatorError = "duplicate_email" | "password_length";

export type CreateOperatorResult = { ok: true; operator: Operator } | { ok: false; error: CreateOperatorError };

/** Trimmed and lowercased, both when stored and when looked up. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function createOperator(input: {
  db: Db;
  now: Date;
  email: string;
  name: string;
  password: string;
  hashing?: PasswordHashing;
}): Promise<CreateOperatorResult> {
  if (!passwordLengthOk(input.password)) return { ok: false, error: "password_length" };

  const passwordHash = await hashPassword(input.password, input.hashing);
  const [row] = await input.db
    .insert(operators)
    .values({ email: normaliseEmail(input.email), name: input.name, passwordHash, createdAt: input.now })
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
