import { agentConfig, type AgentConfig } from "../agent/config";
import { MUTATING_INTENTS, type Intent, type ReasonCode } from "../agent/result";
import type { StoredRun } from "../ledger/runs";

/** The parts of a Run its checks are read from. */
export type ChecksRun = Pick<StoredRun, "intents" | "confidence" | "reasonCodes" | "snapshot" | "reply" | "citedSectionIds" | "toolCalls" | "startedAt">;

export type CheckId =
  | "sender_owns_order"
  | "order_in_window"
  | "policy_allows"
  | "cited_sections_read"
  | "order_facts_read"
  | "no_unbacked_promises"
  | "confident"
  | "whole_thread_read";

export interface Check {
  id: CheckId;
  text: string;
}

/**
 * Whether each Reason code means the Store policy, or the order's state, rules the change out or
 * needs a closer look. Typed against every code, so a new code fails the typecheck until it is
 * decided here, rather than letting "The Store policy allows this change" show by default.
 */
const BLOCKS_CHANGE: Record<ReasonCode, boolean> = {
  policy_decline: true,
  cancel_blocked: true,
  address_after_fulfillment: true,
  cross_country_address: true,
  refund_needs_review: true,
  order_cancelled: true,
  unmatched_item: true,
  no_shipping_address: true,
  email_mismatch: false,
  mutating_multi_intent: false,
  legal_threat: false,
  prompt_injection: false,
  abuse: false,
  low_confidence: false,
  no_policy_match: false,
  unbacked_commitment: false,
  ungrounded_reply: false,
  classify_failed: false,
  draft_failed: false,
  store_unavailable: false,
  chargeback_threat: false,
  upset_customer: false,
  other_intent: false,
  repeated_contact: false,
  ambiguous_order: false,
  delivered_status: false,
  delivery_exception: false,
  tracking_stale: false,
  mutating_action: false,
  budget_exhausted: false,
  history_truncated: false,
  has_attachment: false,
  body_truncated: false,
  agent_unavailable: false,
  not_a_customer: false,
};

const DAY_MS = 86_400_000;

const isMutating = (intent: Intent) => (MUTATING_INTENTS as readonly Intent[]).includes(intent);

/** Whether the Draft read this Policy section and got its text back. */
function readSection(run: ChecksRun, id: string): boolean {
  return run.toolCalls.some((call) => {
    if (call.toolName !== "getPolicySection") return false;
    const input = call.input as { id?: unknown } | null;
    const output = call.output as { error?: unknown } | null;
    return input?.id === id && output !== null && typeof output === "object" && !("error" in output);
  });
}

/**
 * The rules the Run passed, written by code from its Reason codes, Snapshot and tool calls. A rule
 * the Run failed, or one that doesn't apply to it, is left out. The numbers are the agent's
 * defaults, the ones the worker routes with.
 */
export function checksForRun(run: ChecksRun, config: Pick<AgentConfig, "confidenceThreshold" | "orderLookupWindowDays"> = agentConfig): Check[] {
  const has = (code: ReasonCode) => run.reasonCodes.includes(code);
  const checks: Check[] = [];
  if (run.snapshot) {
    if (!has("email_mismatch")) checks.push({ id: "sender_owns_order", text: "Sender's email matches the order" });
    const ageMs = run.startedAt.getTime() - Date.parse(run.snapshot.processedAt);
    if (ageMs <= config.orderLookupWindowDays * DAY_MS) {
      checks.push({ id: "order_in_window", text: `Order placed within the last ${config.orderLookupWindowDays} days` });
    }
    if (run.intents.some(isMutating) && !run.reasonCodes.some((code) => BLOCKS_CHANGE[code])) {
      checks.push({ id: "policy_allows", text: "The Store policy allows this change" });
    }
  }
  if (run.citedSectionIds.length > 0 && run.citedSectionIds.every((id) => readSection(run, id))) {
    checks.push({ id: "cited_sections_read", text: `Every cited Policy section was read (${run.citedSectionIds.length})` });
  }
  if (run.toolCalls.some((call) => call.toolName === "getOrderDetails")) {
    checks.push({ id: "order_facts_read", text: "The agent read the order facts" });
  }
  if (run.reply !== null && !has("unbacked_commitment") && !has("ungrounded_reply")) {
    checks.push({ id: "no_unbacked_promises", text: "The reply promises nothing the store can't back" });
  }
  if (run.confidence !== null && run.confidence >= config.confidenceThreshold) {
    checks.push({
      id: "confident",
      text: `Confidence ${run.confidence.toFixed(2)}, above the ${config.confidenceThreshold.toFixed(2)} threshold`,
    });
  }
  if (!has("history_truncated") && !has("body_truncated")) {
    checks.push({ id: "whole_thread_read", text: "The whole thread was read" });
  }
  return checks;
}
