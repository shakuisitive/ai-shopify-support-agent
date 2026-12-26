import { z } from "zod";
import { databaseUrlSetting, devToolsSettings, gmailSettings, noDevToolsInProduction } from "./env";
import { parseSettings } from "./parse-settings";

// No Shopify settings on purpose: loading fixtures touches only the database, and resetting only
// the database and, for a Gmail Inbox, Gmail's profile.
const devToolsEnvSchema = z
  .object({
    DATABASE_URL: databaseUrlSetting,
    ...devToolsSettings,
    /**
     * Read only by `tickets:reset` on a Gmail Inbox, to ask Gmail for its current point. Optional:
     * without them reset refuses on a Gmail Inbox and deletes nothing. The redirect URI isn't read.
     */
    GMAIL_CLIENT_ID: gmailSettings.GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET: gmailSettings.GMAIL_CLIENT_SECRET,
    INBOX_TOKEN_KEY: gmailSettings.INBOX_TOKEN_KEY,
    /**
     * Read only by `tickets:fixtures --match-seeded-orders`, which checks it there, so a bad value
     * never stops a reset or a default fixtures run.
     */
    SEED_CUSTOMER_EMAIL_BASE: z.string().optional(),
  })
  .superRefine(noDevToolsInProduction);

export type DevToolsEnv = z.infer<typeof devToolsEnvSchema>;

/** The settings the `tickets:reset` and `tickets:fixtures` commands read. Errors name variables only. */
export function loadDevToolsEnv(source: Record<string, string | undefined> = process.env): DevToolsEnv {
  return parseSettings(devToolsEnvSchema, source);
}
