import { z } from "zod";
import type { ActionPayload } from "../store/actions";
import type { Snapshot } from "../store/snapshot";

export const INTENTS = ["order_status", "cancel_order", "refund_request", "address_change", "policy_question", "other"] as const;
export type Intent = (typeof INTENTS)[number];

export const MUTATING_INTENTS = ["cancel_order", "refund_request", "address_change"] as const satisfies readonly Intent[];

export const ROUTES = ["auto", "approval", "escalate"] as const;
export type Route = (typeof ROUTES)[number];

/** Every Run-level reason code the agent can emit. */
export const REASON_CODES = [
  "email_mismatch", "mutating_multi_intent", "legal_threat", "prompt_injection", "abuse",
  "low_confidence", "no_policy_match", "cross_country_address", "unbacked_commitment", "ungrounded_reply",
  "classify_failed", "draft_failed", "store_unavailable", "chargeback_threat", "upset_customer",
  "other_intent", "repeated_contact", "cancel_blocked", "address_after_fulfillment", "ambiguous_order",
  "delivered_status", "delivery_exception", "tracking_stale", "mutating_action", "budget_exhausted",
  "history_truncated", "has_attachment", "body_truncated", "policy_decline", "order_cancelled", "unmatched_item",
  "refund_needs_review", "no_shipping_address", "agent_unavailable", "not_a_customer",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const OUTCOMES = ["completed", "store_unavailable", "budget_exhausted", "classify_failed", "draft_failed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const MODEL_FLAGS = ["chargeback", "legal", "abuse", "upset", "prompt_injection", "not_customer"] as const;
export type ModelFlag = (typeof MODEL_FLAGS)[number];

export const extractedSchema = z.strictObject({
  orderNumbers: z.array(z.string()),
  lineItems: z.array(z.strictObject({ title: z.string(), quantity: z.number().int().positive().nullable() })),
  newAddress: z
    .strictObject({
      line1: z.string().nullable(),
      line2: z.string().nullable(),
      city: z.string().nullable(),
      /** The ISO 3166-2 subdivision code after the country part, like ON for Ontario. */
      provinceCode: z.string().nullable(),
      postcode: z.string().nullable(),
      countryCode: z.string().nullable(),
    })
    .nullable(),
});
export type Extracted = z.infer<typeof extractedSchema>;

export type ModelCallRole = "classify" | "draft";

export interface ModelCallRecord {
  role: ModelCallRole;
  modelId: string;
  /** 1 for the first try; 2 for Classify's retry or the second Draft attempt. */
  attempt: number;
  /** The call's place within its Draft attempt, from 1. Null for Classify. */
  step: number | null;
  /** The usage the SDK reported for the call, untouched (the provider's own `raw` report inside it), for the Run ledger to price. Undefined when the call reported none. */
  usage: unknown;
  /** How long the call took, in whole milliseconds on the caller's clock. Null when the call reported nothing to time. */
  elapsedMs: number | null;
}

export interface DraftResult {
  reply: string;
  citedSectionIds: string[];
  rationale: string;
}

/** One Draft tool call with what it returned, as the model saw it. */
export interface DraftToolResult {
  toolName: string;
  input: unknown;
  output: unknown;
}

export interface DraftToolCall {
  toolName: string;
  input: unknown;
}

/** A Route with the Reason codes that put the Run there. */
export interface RouteDecision {
  route: Route;
  reasonCodes: ReasonCode[];
}

/**
 * What a Run gives on each side of the confidence threshold: `confident` when Classify's confidence
 * clears it, `unsure` when it falls below. The side the Run did not take is worked out, never acted
 * on: for a confident Run it is low confidence alone, and for an unsure one the Draft checks are run
 * as for an Auto Run. The reply was drafted for the side taken, so those checks read that reply.
 */
export interface ThresholdSides {
  confident: RouteDecision;
  unsure: RouteDecision;
}

/** Plain data. Holds no read time and no trace id. */
export interface AgentResult {
  intents: Intent[];
  confidence: number | null;
  extracted: Extracted | null;
  flags: ModelFlag[];
  route: Route;
  reasonCodes: ReasonCode[];
  snapshot: Snapshot | null;
  draft: DraftResult | null;
  /** What the Draft asked each tool, in call order. */
  toolCalls: DraftToolCall[];
  /** The same calls with what each tool returned, an `unknown_section` answer included. */
  toolResults: DraftToolResult[];
  /** Built payloads with caller-supplied ids. */
  actions: ActionPayload[];
  modelCalls: ModelCallRecord[];
  /**
   * Null when no confidence threshold could change the Route: `route()` gave Approval or Escalate
   * for another reason, or the Run stopped before its Draft was checked.
   */
  thresholdSides: ThresholdSides | null;
  /** True when the worker should retry the Run (store outage). */
  retryable: boolean;
  outcome: Outcome;
}
