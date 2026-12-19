import { z } from "zod";
import { parseSettings } from "./parse-settings";

/** The model evals use when `MODEL_ID` is unset. */
export const DEFAULT_MODEL_ID = "gpt-6-luna";

const nonEmpty = z.string().min(1);

const evalEnvSchema = z.object({
  OPENAI_API_KEY: nonEmpty.optional(),
  MODEL_ID: nonEmpty.default(DEFAULT_MODEL_ID),
  /** Unset means no cap. */
  MODEL_SPEND_CAP_USD: z
    .string()
    .regex(/^\d+(\.\d+)?$/, "must be a non-negative USD amount")
    .transform(Number)
    .optional(),
  /** Laminar is used only when this is set. */
  LMNR_PROJECT_API_KEY: nonEmpty.optional(),
});

export type EvalEnv = z.infer<typeof evalEnvSchema>;

/** Eval settings. All optional, so a replay run needs no env at all. */
export function loadEvalEnv(source: Record<string, string | undefined> = process.env): EvalEnv {
  return parseSettings(evalEnvSchema, source);
}

export class MissingOpenAiKeyError extends Error {
  constructor() {
    super("OPENAI_API_KEY is not set. A live eval run calls the model; set it in .env, or run npm run eval:replay to use cached responses only.");
    this.name = "MissingOpenAiKeyError";
  }
}

/** Call before building a provider for a live run. */
export function requireOpenAiKey(env: EvalEnv): string {
  if (!env.OPENAI_API_KEY) throw new MissingOpenAiKeyError();
  return env.OPENAI_API_KEY;
}
