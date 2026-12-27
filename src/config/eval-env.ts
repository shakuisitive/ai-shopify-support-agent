import { z } from "zod";
import { databaseUrlSetting, modelSettings } from "./env";
import { parseSettings } from "./parse-settings";

export { DEFAULT_MODEL_ID } from "./env";

const evalEnvSchema = z.object({
  OPENAI_API_KEY: z.string().min(1).optional(),
  ...modelSettings,
  /** Live runs add the app's model spend from this database to the cap check. Replay never reads it. */
  DATABASE_URL: databaseUrlSetting.optional(),
});

export type EvalEnv = z.infer<typeof evalEnvSchema>;

/** Eval settings. All optional, so a replay run needs no env at all. */
export function loadEvalEnv(source: Record<string, string | undefined> = process.env): EvalEnv {
  return parseSettings(evalEnvSchema, source);
}

export class MissingOpenAiKeyError extends Error {
  constructor() {
    super("OPENAI_API_KEY is not set. A live eval run calls the model; set it in .env, or run in replay mode, which uses cached responses only.");
    this.name = "MissingOpenAiKeyError";
  }
}

/** Call before building a provider for a live run. */
export function requireOpenAiKey(env: EvalEnv): string {
  if (!env.OPENAI_API_KEY) throw new MissingOpenAiKeyError();
  return env.OPENAI_API_KEY;
}
