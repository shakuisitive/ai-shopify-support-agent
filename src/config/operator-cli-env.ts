import { z } from "zod";
import { databaseUrlSetting } from "./env";
import { parseSettings } from "./parse-settings";

// Database only on purpose: Operators can be created before the Shopify settings are filled in.
const operatorCliEnvSchema = z.object({
  DATABASE_URL: databaseUrlSetting,
});

export type OperatorCliEnv = z.infer<typeof operatorCliEnvSchema>;

export function loadOperatorCliEnv(
  source: Record<string, string | undefined> = process.env,
): OperatorCliEnv {
  return parseSettings(operatorCliEnvSchema, source);
}
