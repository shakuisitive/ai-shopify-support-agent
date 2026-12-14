import { generateText, NoObjectGeneratedError, NoOutputGeneratedError, Output, type LanguageModel } from "ai";
import { z } from "zod";
import type { AgentConfig } from "./config";
import { CLASSIFY_SYSTEM_PROMPT, renderClassifyPrompt } from "./prompts";
import { telemetryOptions } from "./telemetry";
import { extractedSchema, INTENTS, MODEL_FLAGS, type ModelCallRecord, type ReasonCode } from "./result";
import type { TicketInput } from "./ticket-input";

export const classificationSchema = z.strictObject({
  intents: z.array(z.enum(INTENTS)),
  confidence: z.number().min(0).max(1),
  extracted: extractedSchema,
  flags: z.array(z.enum(MODEL_FLAGS)),
});

export type Classification = z.infer<typeof classificationSchema>;

export type ClassifyResult =
  | { ok: true; classification: Classification; modelCalls: ModelCallRecord[] }
  | { ok: false; reasonCode: Extract<ReasonCode, "classify_failed">; modelCalls: ModelCallRecord[] };

export interface ClassifyDeps {
  model: LanguageModel;
  config: Pick<AgentConfig, "historyCap">;
  /** Stable telemetry session id (the Ticket id). */
  sessionId?: string;
}

/** One call plus one retry for invalid output; the SDK's own network retries are off. */
const ATTEMPTS = 2;

/**
 * One structured-output call with no tools. It sees only the capped Message text: no order data,
 * no Route, no store. Invalid output, including an empty Intent list, is retried once and then
 * gives `classify_failed`. Any other failure (network, auth) is thrown for the caller. Repeated
 * Intents are collapsed, keeping first-seen order.
 */
export async function classify(ticket: TicketInput, deps: ClassifyDeps): Promise<ClassifyResult> {
  const modelId = typeof deps.model === "string" ? deps.model : deps.model.modelId;
  const modelCalls: ModelCallRecord[] = [];
  const record = (usage: unknown) => modelCalls.push({ role: "classify", modelId, usage });
  const prompt = renderClassifyPrompt(ticket, deps.config.historyCap);

  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    let output: Classification;
    try {
      const result = await generateText({
        model: deps.model,
        system: CLASSIFY_SYSTEM_PROMPT,
        prompt,
        output: Output.object({ schema: classificationSchema }),
        maxRetries: 0,
        providerOptions: { openai: { reasoningEffort: "none" } },
        ...telemetryOptions("agent.classify", deps.sessionId),
      });
      record(result.usage);
      output = result.output;
    } catch (error) {
      if (NoObjectGeneratedError.isInstance(error)) {
        record(error.usage);
        continue;
      }
      if (NoOutputGeneratedError.isInstance(error)) {
        record(undefined);
        continue;
      }
      throw error;
    }
    if (output.intents.length === 0) continue;
    return { ok: true, classification: { ...output, intents: [...new Set(output.intents)] }, modelCalls };
  }
  return { ok: false, reasonCode: "classify_failed", modelCalls };
}
