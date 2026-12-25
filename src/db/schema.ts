import { boolean, customType, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => Buffer.from(value),
});

/**
 * The staff who sign in to review Actions. Rows are deactivated, never deleted, so every
 * decision an Operator made can always name them.
 */
export const operators = pgTable("operators", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Stored trimmed and lowercased, so uniqueness is case-insensitive. */
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** argon2id, with its parameters encoded in the hash. */
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
});

/**
 * One row per sign-in session: a browser an Operator signed in on. Only the SHA-256 of the
 * cookie's token is kept, so a copy of this table can't be used to sign in.
 */
export const operatorSessions = pgTable(
  "operator_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operators.id),
    tokenHash: bytea("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    absoluteExpiresAt: timestamp("absolute_expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("operator_sessions_operator_id_idx").on(t.operatorId)],
);

/**
 * One row per failed sign-in, counted to slow password guessing. The email is normalised and may
 * belong to no Operator. Successful sign-ins are never stored here.
 */
export const operatorSignInFailures = pgTable(
  "operator_sign_in_failures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    ip: text("ip").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("operator_sign_in_failures_email_ip_at_idx").on(t.email, t.ip, t.at),
    index("operator_sign_in_failures_ip_at_idx").on(t.ip, t.at),
  ],
);
