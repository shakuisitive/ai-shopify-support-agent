import { z } from "zod";
import { appSettings, appSettingsRules } from "./env";
import { parseSettings } from "./parse-settings";

/** Settings only the worker reads. The web app's loader leaves them out, so it never sees the OpenAI key. */
const workerSettings = {
  /** The worker runs the agent, so it refuses to start without the key. */
  OPENAI_API_KEY: z.string().min(1),
  /** How often the sweep looks for stranded work, in seconds; at least 5, like the Inbox poll. */
  SWEEP_SECONDS: z.coerce.number().int().min(5).default(30),
};

const workerEnvSchema = z.object({ ...appSettings, ...workerSettings }).superRefine(appSettingsRules);

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

/** The worker's settings: the app's plus its own. Errors name variables only, never their values. */
export function loadWorkerEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  return parseSettings(workerEnvSchema, source);
}
