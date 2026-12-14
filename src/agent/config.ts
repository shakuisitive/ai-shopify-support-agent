import { z } from "zod";

const positiveInt = z.number().int().positive();

export const agentConfigSchema = z.strictObject({
  /** Confidence below this moves Auto to Approval (`low_confidence`). */
  confidenceThreshold: z.number().min(0).max(1),
  /** Calendar days without a tracking update before `tracking_stale` applies (strictly greater). */
  staleTrackingDays: positiveInt,
  /** `repeated_contact`: this many inbound Messages, or another open Ticket within `days`. */
  repeatedContact: z.strictObject({ inboundMessages: positiveInt, days: positiveInt }),
  /** What the model sees of a long TicketInput. */
  historyCap: z.strictObject({ messages: positiveInt, chars: positiveInt }),
  /** Most steps in the Draft tool loop. */
  draftStepCap: positiveInt,
  /** Orders older than this many calendar days (by `processedAt`) are not looked up. */
  orderLookupWindowDays: positiveInt,
  /** Most orders returned when matching a sender by email. */
  emailLookupLimit: positiveInt,
});

export type AgentConfig = z.infer<typeof agentConfigSchema>;

/** Top-level keys may be overridden; a nested object is replaced whole, not merged. */
export type AgentConfigOverrides = Partial<AgentConfig>;

/** The refund window is not here: it comes from the policy config. */
export const agentConfig: AgentConfig = agentConfigSchema.parse({
  confidenceThreshold: 0.85,
  staleTrackingDays: 7,
  repeatedContact: { inboundMessages: 3, days: 7 },
  historyCap: { messages: 8, chars: 32_000 },
  draftStepCap: 4,
  orderLookupWindowDays: 60,
  emailLookupLimit: 5,
});

/** Defaults with the caller's overrides applied and the result validated. */
export function resolveAgentConfig(overrides: AgentConfigOverrides = {}): AgentConfig {
  return agentConfigSchema.parse({ ...agentConfig, ...overrides });
}
