import { generateText, NoObjectGeneratedError, NoOutputGeneratedError, Output, type LanguageModel } from "ai";
import { z } from "zod";
import type { AgentConfig } from "./config";
import { CLASSIFY_SYSTEM_PROMPT, renderClassifyPrompt } from "./prompts";
import { extractedSchema, INTENTS, MODEL_FLAGS, type Extracted, type Intent, type ModelCallRecord, type ModelFlag } from "./result";
import type { TicketInput } from "./ticket-input";

export const classificationSchema = z.strictObject({
  intents: z.array(z.enum(INTENTS)),
  confidence: z.number().min(0).max(1),
  extracted: extractedSchema,
  flags: z.array(z.enum(MODEL_FLAGS)),
});

export interface Classification {
  intents: Intent[];
  confidence: number;
  extracted: Extracted;
  flags: ModelFlag[];
}

export type ClassifyResult =
  | { ok: true; classification: Classification; modelCalls: ModelCallRecord[] }
  | { ok: false; reasonCode: "classify_failed"; modelCalls: ModelCallRecord[] };

export interface ClassifyDeps {
  model: LanguageModel;
  config: AgentConfig;
}

/** One call plus one retry for invalid output; the SDK's own network retries are off. */
const ATTEMPTS = 2;

/**
 * One structured-output call with no tools. It sees only the capped Message text: no order data,
 * no Route, no store. Invalid output, including an empty Intent list, is retried once and then
 * gives `classify_failed`. Any other failure (network, auth) is thrown for the caller.
 */
export async function classify(ticket: TicketInput, deps: ClassifyDeps): Promise<ClassifyResult> {
  const modelId = typeof deps.model === "string" ? deps.model : deps.model.modelId;
  const modelCalls: ModelCallRecord[] = [];
  const prompt = renderClassifyPrompt(ticket, deps.config.historyCap);

  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      const result = await generateText({
        model: deps.model,
        system: CLASSIFY_SYSTEM_PROMPT,
        prompt,
        output: Output.object({ schema: classificationSchema }),
        maxRetries: 0,
        providerOptions: { openai: { reasoningEffort: "none" } },
        telemetry: { functionId: "agent.classify" },
      });
      modelCalls.push({ role: "classify", modelId, usage: result.usage });
      const { intents, ...rest } = result.output;
      if (intents.length === 0) continue;
      return { ok: true, classification: { intents: [...new Set(intents)], ...rest }, modelCalls };
    } catch (error) {
      if (NoObjectGeneratedError.isInstance(error)) {
        modelCalls.push({ role: "classify", modelId, usage: error.usage });
        continue;
      }
      if (NoOutputGeneratedError.isInstance(error)) {
        modelCalls.push({ role: "classify", modelId, usage: undefined });
        continue;
      }
      throw error;
    }
  }
  return { ok: false, reasonCode: "classify_failed", modelCalls };
}
