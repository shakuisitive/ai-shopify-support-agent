import { z } from "zod";

/** Store timezone used when `STORE_TIMEZONE` is unset. The fake store defaults to the same. */
export const DEFAULT_STORE_TIMEZONE = "America/New_York";

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const nonEmpty = z.string().min(1);

/** The one `DATABASE_URL` rule, shared by every loader that reads it. */
export const databaseUrlSetting = nonEmpty.refine((v) => URL.canParse(v), "must be a URL");

const envSchema = z.object({
  DATABASE_URL: databaseUrlSetting,
  SHOPIFY_STORE_DOMAIN: nonEmpty.regex(
    /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i,
    "must be a *.myshopify.com host",
  ),
  SHOPIFY_CLIENT_ID: nonEmpty,
  SHOPIFY_CLIENT_SECRET: nonEmpty,
  SHOPIFY_API_VERSION: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .default("2026-10"),
  STORE_TIMEZONE: nonEmpty.refine(isTimeZone, "must be an IANA time zone").default(DEFAULT_STORE_TIMEZONE),
  SEED_ALLOWED_STORE: nonEmpty.optional(),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  readonly variables: string[];
  constructor(variables: string[]) {
    super(`Invalid environment: ${variables.join(", ")}`);
    this.name = "EnvError";
    this.variables = variables;
  }
}

/** Validates settings. Errors name variables only, never their values. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const cleaned: Record<string, string | undefined> = {};
  for (const key of Object.keys(envSchema.shape)) {
    const v = source[key];
    cleaned[key] = v === "" ? undefined : v;
  }
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const names = new Set(result.error.issues.map((i) => String(i.path[0])));
    throw new EnvError([...names]);
  }
  return result.data;
}
