import { boolean, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
