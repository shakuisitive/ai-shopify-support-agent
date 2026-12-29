import { z } from "zod";
import { appSettings, appSettingsRules } from "./env";
import { parseSettings } from "./parse-settings";

/** Settings only the worker reads. The web app's loader leaves them out, so it never sees the OpenAI key. */
const workerSettings = {
  /** The worker runs the agent, so it refuses to start without the key. */
  OPENAI_API_KEY: z.string().min(1),
  /**
   * The support address on a shared mailbox, like a `+alias` on a personal Gmail. When set, only mail
   * sent to it (in To, Cc or Delivered-To) opens a Ticket; unset, every customer email does.
   */
  INBOX_ONLY_TO: z.string().trim().toLowerCase().pipe(z.email()).nullable().default(null),
  /** How often the sweep looks for stranded work, in seconds; at least 5, like the Inbox poll. */
  SWEEP_SECONDS: z.coerce.number().int().min(5).default(30),
  /** How long a started cancel is polled before it is `unknown`, in whole seconds; at least 10. */
  CANCEL_POLL_MAX_SECONDS: z.coerce.number().int().min(10).default(120),
  /**
   * How long an Action may stay `executing` after its claim before the sweep calls it `unknown`, in
   * whole seconds; must be above CANCEL_POLL_MAX_SECONDS, so a cancel still being polled is never cut off.
   */
  EXECUTION_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(300),
  /**
   * The waits before the second and third attempt of a Run that couldn't reach the store or whose
   * agent call threw, in whole seconds above 0, like `60,300`.
   */
  STORE_RETRY_DELAYS_SECONDS: z
    .string()
    .regex(/^\s*[1-9]\d*\s*,\s*[1-9]\d*\s*$/)
    .transform((value): readonly [number, number] => {
      const [first, second] = value.split(",").map(Number);
      return [first ?? 0, second ?? 0];
    })
    .default([60, 300]),
};

/** The execution timeout must outlast the cancel poll, or the sweep would end a cancel still being polled. */
function timeoutOutlastsCancelPoll(
  settings: { EXECUTION_TIMEOUT_SECONDS: number; CANCEL_POLL_MAX_SECONDS: number },
  ctx: z.RefinementCtx,
): void {
  if (settings.EXECUTION_TIMEOUT_SECONDS <= settings.CANCEL_POLL_MAX_SECONDS) {
    ctx.addIssue({
      code: "custom",
      path: ["EXECUTION_TIMEOUT_SECONDS"],
      message: "must be above CANCEL_POLL_MAX_SECONDS",
    });
  }
}

const workerEnvSchema = z.object({ ...appSettings, ...workerSettings }).superRefine((settings, ctx) => {
  appSettingsRules(settings, ctx);
  timeoutOutlastsCancelPoll(settings, ctx);
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

/** The worker's settings: the app's plus its own. Errors name variables only, never their values. */
export function loadWorkerEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  return parseSettings(workerEnvSchema, source);
}
