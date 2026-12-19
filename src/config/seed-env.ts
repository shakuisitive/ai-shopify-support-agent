import { z } from "zod";
import { DEFAULT_STORE_TIMEZONE } from "./env";
import { parseSettings } from "./parse-settings";

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const nonEmpty = z.string().min(1);

// Shopify-only on purpose: the seed commands never touch the database.
const seedEnvSchema = z.object({
  SHOPIFY_STORE_DOMAIN: nonEmpty.regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i, "must be a *.myshopify.com host"),
  SHOPIFY_CLIENT_ID: nonEmpty,
  SHOPIFY_CLIENT_SECRET: nonEmpty,
  SHOPIFY_API_VERSION: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .default("2026-10"),
  STORE_TIMEZONE: nonEmpty.refine(isTimeZone, "must be an IANA time zone").default(DEFAULT_STORE_TIMEZONE),
  /** The only store the seed may touch. `createSeedClient` refuses to run without it. */
  SEED_ALLOWED_STORE: nonEmpty.optional(),
  /** Gmail local part; seeded customers get `<base>+<tag>@gmail.com`. Needed by seed and verify. */
  SEED_CUSTOMER_EMAIL_BASE: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.]*$/i, "must be a Gmail local part with no + tag")
    .optional(),
});

export type SeedEnv = z.infer<typeof seedEnvSchema>;

export function loadSeedEnv(source: Record<string, string | undefined> = process.env): SeedEnv {
  return parseSettings(seedEnvSchema, source);
}
