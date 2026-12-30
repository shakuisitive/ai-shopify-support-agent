import { z } from "zod";
import { INBOX_ADAPTERS } from "../db/schema";
import { DEFAULT_TRACE_RETENTION_DAYS } from "../ledger/trace-retention";
import { usdToMicros } from "./prices";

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

const wholeHours = z.coerce.number().int().positive();

/** The two sign-in session lifetimes, shared by every loader that reads them. */
export const signInSessionSettings = {
  OPERATOR_SESSION_ABSOLUTE_HOURS: wholeHours.default(168),
  OPERATOR_SESSION_IDLE_HOURS: wholeHours.default(24),
};

/** The idle lifetime can't outlast the absolute one. Names the idle setting when it does. */
export function idleWithinAbsolute(
  settings: { OPERATOR_SESSION_ABSOLUTE_HOURS: number; OPERATOR_SESSION_IDLE_HOURS: number },
  ctx: z.RefinementCtx,
): void {
  // A bad absolute value is already named on its own; comparing against it would blame idle too.
  if (!wholeHours.safeParse(settings.OPERATOR_SESSION_ABSOLUTE_HOURS).success) return;
  if (settings.OPERATOR_SESSION_IDLE_HOURS > settings.OPERATOR_SESSION_ABSOLUTE_HOURS) {
    ctx.addIssue({
      code: "custom",
      path: ["OPERATOR_SESSION_IDLE_HOURS"],
      message: "must be no more than OPERATOR_SESSION_ABSOLUTE_HOURS",
    });
  }
}

/** The Shopify store settings, shared by the app and seed loaders so each is checked one way. */
export const shopifySettings = {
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
};

/** The fake address the local Inbox adapter receives mail at, when `LOCAL_INBOX_ADDRESS` is unset. */
export const DEFAULT_LOCAL_INBOX_ADDRESS = "support@demo-store.test";

const trueOrFalse = z.enum(["true", "false"]).default("false").transform((v) => v === "true");

/** Dev tools fake and wipe Ticket data, so production refuses them at load. */
export function noDevToolsInProduction(
  settings: { DEV_TOOLS: boolean; NODE_ENV?: string },
  ctx: z.RefinementCtx,
): void {
  if (settings.DEV_TOOLS && settings.NODE_ENV === "production") {
    ctx.addIssue({ code: "custom", path: ["DEV_TOOLS"], message: "must not be true in production" });
  }
}

/** The Inbox and dev tool settings, shared by the app and the dev tool commands. */
export const devToolsSettings = {
  NODE_ENV: z.string().optional(),
  /** Where mail comes from: the real Gmail Inbox, or a table of fake mail for development and tests. */
  INBOX_ADAPTER: z.enum(INBOX_ADAPTERS).default("gmail"),
  /** The Simulate form, fixtures and Ticket data reset. Never in production. */
  DEV_TOOLS: trueOrFalse,
  LOCAL_INBOX_ADDRESS: z.string().trim().toLowerCase().pipe(z.email()).default(DEFAULT_LOCAL_INBOX_ADDRESS),
  /** The cap on a Message's new content, the words left once quoted history is removed. */
  INBOX_BODY_MAX_CHARS: z.coerce.number().int().positive().default(8000),
  /** The most `messages.list` pages one resync reads after the history point has expired. */
  INBOX_RESYNC_MAX_PAGES: z.coerce.number().int().positive().default(5),
};

/** Exactly 32 bytes in base64 is 43 characters and one `=` of padding. */
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

/** The Google OAuth client and the key the refresh token is stored under. Required only for the Gmail adapter. */
export const gmailSettings = {
  GMAIL_CLIENT_ID: nonEmpty.optional(),
  GMAIL_CLIENT_SECRET: nonEmpty.optional(),
  /** Where Google sends the Operator back after consent; must match the OAuth client's setting exactly. */
  GMAIL_REDIRECT_URI: nonEmpty.refine((v) => URL.canParse(v), "must be a URL").optional(),
  /** AES-256-GCM key for the stored refresh token: 32 random bytes, base64. */
  INBOX_TOKEN_KEY: z
    .string()
    .regex(BASE64_32_BYTES, "must be 32 bytes, base64")
    .transform((v) => Buffer.from(v, "base64"))
    .optional(),
};

/** With the Gmail adapter, every Gmail setting must be set. Names each missing one. */
function gmailSettingsForGmailAdapter(
  settings: { INBOX_ADAPTER: string } & { [K in keyof typeof gmailSettings]?: unknown },
  ctx: z.RefinementCtx,
): void {
  if (settings.INBOX_ADAPTER !== "gmail") return;
  for (const name of Object.keys(gmailSettings) as (keyof typeof gmailSettings)[]) {
    if (settings[name] === undefined) ctx.addIssue({ code: "custom", path: [name], message: "required for the Gmail adapter" });
  }
}

/** A non-negative amount in USD, written as plain digits with an optional decimal part: "5", "0.99". */
const usdAmount = z
  .string()
  .regex(/^\d+(\.\d+)?$/, "must be a non-negative USD amount")
  .transform(Number);

/** The model used when `MODEL_ID` is unset. */
export const DEFAULT_MODEL_ID = "gpt-6-luna";

/** The model, its spend cap and the Laminar key, shared by the app and eval loaders. */
export const modelSettings = {
  MODEL_ID: nonEmpty.default(DEFAULT_MODEL_ID),
  /** In USD. Unset means no cap. */
  MODEL_SPEND_CAP_USD: usdAmount.optional(),
  /** Laminar is used only when this is set. */
  LMNR_PROJECT_API_KEY: nonEmpty.optional(),
};

/** Every setting the web app and the worker share. */
export const appSettings = {
  DATABASE_URL: databaseUrlSetting,
  ...shopifySettings,
  ...signInSessionSettings,
  /** Only behind a reverse proxy that appends X-Forwarded-For; otherwise a client could pick its own IP. */
  TRUST_PROXY: trueOrFalse,
  ...devToolsSettings,
  ...gmailSettings,
  /** How often the worker polls the Inbox, in seconds. */
  INBOX_POLL_SECONDS: z.coerce.number().int().min(5).default(60),
  /**
   * How long an approved reply waits for a disconnected Inbox before it fails, in whole hours. Shared:
   * the worker gives up on it, and the Ticket page says when it will.
   */
  REPLY_DEFERRAL_HOURS: z.coerce.number().int().positive().default(24),
  ...modelSettings,
  /** Needed to build trace links. */
  LMNR_PROJECT_ID: nonEmpty.optional(),
  /** How many days Laminar keeps a trace; older Runs' links are shown as likely expired. */
  TRACE_RETENTION_DAYS: z
    .string()
    .regex(/^\d+$/, "must be a whole number of days")
    .transform(Number)
    .pipe(z.number().int().positive())
    .default(DEFAULT_TRACE_RETENTION_DAYS),
};

/** The checks across the shared settings, which any loader holding `appSettings` runs too. */
export function appSettingsRules(settings: z.output<z.ZodObject<typeof appSettings>>, ctx: z.RefinementCtx): void {
  idleWithinAbsolute(settings, ctx);
  noDevToolsInProduction(settings, ctx);
  gmailSettingsForGmailAdapter(settings, ctx);
}

const envSchema = z
  .object({
    ...appSettings,
    /**
     * The per-resolution fee assumed for a support SaaS tool, in USD, for the daily report's
     * comparison: an assumption to look up and cite. Unset means no comparison. Only the web app reads it.
     */
    SAAS_FEE_PER_RESOLUTION_USD: usdAmount.optional(),
  })
  .superRefine(appSettingsRules);

export type Env = z.infer<typeof envSchema>;

/** The spend cap in whole micro-dollars, or null when there is no cap. */
export function spendCapMicros(env: { MODEL_SPEND_CAP_USD?: number }): number | null {
  return env.MODEL_SPEND_CAP_USD === undefined ? null : usdToMicros(env.MODEL_SPEND_CAP_USD);
}

/** The assumed per-resolution fee in whole micro-dollars, or null when none is set. */
export function saasFeeMicros(env: { SAAS_FEE_PER_RESOLUTION_USD?: number }): number | null {
  return env.SAAS_FEE_PER_RESOLUTION_USD === undefined ? null : usdToMicros(env.SAAS_FEE_PER_RESOLUTION_USD);
}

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
