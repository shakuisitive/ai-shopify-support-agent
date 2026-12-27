import { describe, expect, it } from "vitest";
import { INTENTS, MUTATING_INTENTS, OUTCOMES, REASON_CODES, ROUTES, type AgentResult } from "./result";

describe("closed lists", () => {
  it("match the spec", () => {
    expect(INTENTS).toEqual(["order_status", "cancel_order", "refund_request", "address_change", "policy_question", "other"]);
    expect(MUTATING_INTENTS).toEqual(["cancel_order", "refund_request", "address_change"]);
    expect(ROUTES).toEqual(["auto", "approval", "escalate"]);
    expect(OUTCOMES).toEqual(["completed", "store_unavailable", "budget_exhausted", "classify_failed", "draft_failed"]);
    expect(new Set(REASON_CODES).size).toBe(REASON_CODES.length);
    for (const c of ["email_mismatch", "store_unavailable", "budget_exhausted", "history_truncated", "policy_decline", "unmatched_item"]) {
      expect(REASON_CODES).toContain(c);
    }
  });

  it("has no read time or trace id on the result", () => {
    const result: AgentResult = {
      intents: [], confidence: null, extracted: null, flags: [], route: "escalate", reasonCodes: [],
      snapshot: null, draft: null, toolCalls: [], toolResults: [], actions: [], modelCalls: [], thresholdSides: null, retryable: false, outcome: "completed",
    };
    expect(Object.keys(result).filter((k) => /time|trace|readAt|At$/i.test(k))).toEqual([]);
    // @ts-expect-error no such key
    void result.traceId;
  });
});
