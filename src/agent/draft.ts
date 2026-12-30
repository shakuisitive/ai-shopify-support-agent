import { generateText, isStepCount, NoObjectGeneratedError, NoOutputGeneratedError, Output, type LanguageModel, type ToolSet } from "ai";
import { z } from "zod";
import { createDraftTools } from "../store/draft-tools";
import type { StorePolicy } from "../store/policy/loader";
import type { Snapshot } from "../store/snapshot";
import type { AgentConfig } from "./config";
import { DRAFT_SYSTEM_PROMPT, renderDraftPrompt } from "./prompts";
import { modelCallRecorder, type MonotonicMs } from "./model-calls";
import { stripSectionTags } from "./section-tags";
import { telemetryOptions } from "./telemetry";
import type { DraftResult, DraftToolCall, DraftToolResult, Intent, ModelCallRecord, ReasonCode, Route } from "./result";
import type { DraftPlan, PlannedAction } from "./route";
import type { TicketInput } from "./ticket-input";

export const draftOutputSchema = z.strictObject({
  reply: z.string(),
  citedSectionIds: z.array(z.string()),
  rationale: z.string(),
});

export interface DraftInput {
  ticket: Pick<TicketInput, "messages">;
  intents: readonly Intent[];
  route: Route;
  reasonCodes: readonly ReasonCode[];
  /** From `route()`. Null when no Draft may be written. */
  plan: DraftPlan | null;
  actions: readonly PlannedAction[];
  /** The verified order, or null: then only the policy tool is registered. */
  snapshot: Snapshot | null;
}

export interface DraftDeps {
  model: LanguageModel;
  config: Pick<AgentConfig, "historyCap" | "draftStepCap">;
  policy: StorePolicy;
  timeZone: string;
  /** Whether an Escalate Route still gets a holding reply. */
  draftOnEscalate: boolean;
  /** Times each model call. */
  monotonicMs: MonotonicMs;
  /** Stable telemetry session id (the Ticket id). */
  sessionId?: string;
}

export type DraftOutcome =
  | { kind: "skipped" }
  | { kind: "drafted"; draft: DraftResult; toolCalls: DraftToolCall[]; toolResults: DraftToolResult[]; modelCalls: ModelCallRecord[] }
  | { kind: "failed"; reasonCode: Extract<ReasonCode, "draft_failed">; modelCalls: ModelCallRecord[] };

/** One call plus one retry for an unparseable or step-capped Draft; the SDK's own network retries are off. */
const ATTEMPTS = 2;

/** A suspected injection or abuse never gets a Draft, whatever the plan says. */
const NEVER_DRAFT: readonly ReasonCode[] = ["prompt_injection", "abuse"];

/**
 * The read-only tool loop that writes the reply. Tools are bound to the verified Snapshot and only
 * those the plan allows are registered; none takes an order id or email. Skipped for an Escalate
 * unless `draftOnEscalate`, and always for a suspected injection or abuse. A tag naming a Policy
 * section is removed from the reply, since the cited sections are reported apart. Output that cannot be
 * parsed, or a loop that hits the step cap without answering, is retried once and then fails.
 * Other errors (network, auth) are thrown for the caller.
 */
export async function draft(input: DraftInput, deps: DraftDeps): Promise<DraftOutcome> {
  const { plan } = input;
  if (plan === null) return { kind: "skipped" };
  if (input.route === "escalate" && !deps.draftOnEscalate) return { kind: "skipped" };
  if (input.reasonCodes.some((c) => NEVER_DRAFT.includes(c))) return { kind: "skipped" };

  const modelId = typeof deps.model === "string" ? deps.model : deps.model.modelId;
  const recorder = modelCallRecorder("draft", modelId, deps.monotonicMs);
  const modelCalls = recorder.records;

  // After an email mismatch the order is not the sender's: nothing of it is registered or shown, whatever the caller passed.
  const snapshot = input.reasonCodes.includes("email_mismatch") ? null : input.snapshot;
  const allTools = createDraftTools(snapshot, { timeZone: deps.timeZone, policy: deps.policy }) as ToolSet;
  const tools = Object.fromEntries(Object.entries(allTools).filter(([name]) => (plan.tools as readonly string[]).includes(name)));

  const prompt = renderDraftPrompt({ ...input, plan, snapshot, policyIndex: deps.policy.index }, deps.config.historyCap);

  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const thisAttempt = recorder.attempt(attempt);
    try {
      const result = await generateText({
        model: deps.model,
        system: DRAFT_SYSTEM_PROMPT,
        prompt,
        tools,
        stopWhen: isStepCount(deps.config.draftStepCap),
        output: Output.object({ schema: draftOutputSchema }),
        maxRetries: 0,
        providerOptions: { openai: { reasoningEffort: "none" } },
        ...telemetryOptions("agent.draft", deps.sessionId),
        ...thisAttempt.callbacks,
      });
      const output = { ...result.output, reply: stripSectionTags(result.output.reply, deps.policy.index.flatMap((s) => [s.title, s.id])) };
      if (output.reply.trim() === "") continue;
      const toolCalls = result.steps.flatMap((s) => s.toolCalls.map((c) => ({ toolName: c.toolName, input: c.input })));
      const toolResults = result.steps.flatMap((s) => s.toolResults.map((r) => ({ toolName: r.toolName, input: r.input, output: r.output })));
      return { kind: "drafted", draft: output, toolCalls, toolResults, modelCalls };
    } catch (error) {
      if (NoObjectGeneratedError.isInstance(error) || NoOutputGeneratedError.isInstance(error)) {
        thisAttempt.noOutput();
        continue;
      }
      throw error;
    }
  }
  return { kind: "failed", reasonCode: "draft_failed", modelCalls };
}
