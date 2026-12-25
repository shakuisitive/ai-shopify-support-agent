import { z } from "zod";
import { databaseUrlSetting, idleWithinAbsolute, signInSessionSettings } from "./env";
import { parseSettings } from "./parse-settings";

// No Shopify settings on purpose: Operators can be created before those are filled in.
const operatorCliEnvSchema = z
  .object({
    DATABASE_URL: databaseUrlSetting,
    ...signInSessionSettings,
  })
  .superRefine(idleWithinAbsolute);

export type OperatorCliEnv = z.infer<typeof operatorCliEnvSchema>;

export function loadOperatorCliEnv(
  source: Record<string, string | undefined> = process.env,
): OperatorCliEnv {
  return parseSettings(operatorCliEnvSchema, source);
}
