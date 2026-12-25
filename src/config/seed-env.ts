import { z } from "zod";
import { shopifySettings } from "./env";
import { parseSettings } from "./parse-settings";

const nonEmpty = z.string().min(1);

/** A Gmail local part with no `+` tag: what `SEED_CUSTOMER_EMAIL_BASE` must be. */
export const GMAIL_LOCAL_PART = /^[a-z0-9][a-z0-9.]*$/i;

// Shopify-only on purpose: the seed commands never touch the database.
const seedEnvSchema = z.object({
  ...shopifySettings,
  /** The only store the seed may touch. `createSeedClient` refuses to run without it. */
  SEED_ALLOWED_STORE: nonEmpty.optional(),
  /** Gmail local part; seeded customers get `<base>+<tag>@gmail.com`. Needed by seed and verify. */
  SEED_CUSTOMER_EMAIL_BASE: z
    .string()
    .regex(GMAIL_LOCAL_PART, "must be a Gmail local part with no + tag")
    .optional(),
});

export type SeedEnv = z.infer<typeof seedEnvSchema>;

export function loadSeedEnv(source: Record<string, string | undefined> = process.env): SeedEnv {
  return parseSettings(seedEnvSchema, source);
}
