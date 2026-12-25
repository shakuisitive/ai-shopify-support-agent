import { z } from "zod";
import { databaseUrlSetting, devToolsSettings, noDevToolsInProduction } from "./env";
import { parseSettings } from "./parse-settings";

// No Shopify settings on purpose: resetting and loading fixtures touch only the database.
const devToolsEnvSchema = z
  .object({
    DATABASE_URL: databaseUrlSetting,
    ...devToolsSettings,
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
