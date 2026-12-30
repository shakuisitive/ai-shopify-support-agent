import { describe, expect, it } from "vitest";
import type { DraftToolResult, ReasonCode } from "../agent/result";
import { checksForRun, type CheckId, type ChecksRun } from "./checks";
import { snapshotOf } from "./testing/snapshot";

const section = (id: string): DraftToolResult => ({ toolName: "getPolicySection", input: { id }, output: { id, title: id, text: "..." } });
const orderDetails: DraftToolResult = { toolName: "getOrderDetails", input: {}, output: { name: "#5002" } };

/** A refund Run that passed every rule: it went to Approval only because it changes money. */
function run(over: Partial<ChecksRun> = {}): ChecksRun {
  return {
    intents: ["refund_request"],
    confidence: 0.94,
    reasonCodes: ["mutating_action"],
    snapshot: snapshotOf(),
    reply: "Your refund is on its way.",
    citedSectionIds: ["refunds"],
    toolCalls: [orderDetails, section("refunds")],
    // The Snapshot's order was placed on Dec 20.
    startedAt: new Date("2026-12-27T09:00:00Z"),
    ...over,
  };
}

const ids = (r: ChecksRun) => checksForRun(r).map((check) => check.id);

const ALL: CheckId[] = [
  "sender_owns_order",
  "order_in_window",
  "policy_allows",
  "cited_sections_read",
  "order_facts_read",
  "no_unbacked_promises",
  "confident",
  "whole_thread_read",
];

describe("checksForRun", () => {
  it("lists every rule a clean Run passed, in words", () => {
    expect(checksForRun(run())).toEqual([
      { id: "sender_owns_order", text: "Sender's email matches the order" },
      { id: "order_in_window", text: "Order placed within the last 60 days" },
      { id: "policy_allows", text: "The Store policy allows this change" },
      { id: "cited_sections_read", text: "Every cited Policy section was read (1)" },
      { id: "order_facts_read", text: "The agent read the order facts" },
      { id: "no_unbacked_promises", text: "The reply promises nothing the store can't back" },
      { id: "confident", text: "Confidence 0.94, above the 0.85 threshold" },
      { id: "whole_thread_read", text: "The whole thread was read" },
    ]);
  });

  it.each<[string, Partial<ChecksRun>, CheckId[]]>([
    ["no order was read", { snapshot: null }, ["sender_owns_order", "order_in_window", "policy_allows"]],
    ["the sender doesn't own the order", { reasonCodes: ["email_mismatch"] }, ["sender_owns_order"]],
    ["its order was placed more than 60 days before the Run", { startedAt: new Date("2027-02-19T09:00:00Z") }, ["order_in_window"]],
    ...(["policy_decline", "cancel_blocked", "address_after_fulfillment", "cross_country_address", "refund_needs_review", "order_cancelled", "unmatched_item", "no_shipping_address"] as ReasonCode[]).map(
      (code): [string, Partial<ChecksRun>, CheckId[]] => [`it carries ${code}`, { reasonCodes: [code] }, ["policy_allows"]],
    ),
    ["it only answered a question, with no change to allow", { intents: ["order_status"], reasonCodes: [] }, ["policy_allows"]],
    ["it cited nothing", { citedSectionIds: [] }, ["cited_sections_read"]],
    ["a cited section was never read", { citedSectionIds: ["refunds", "returns"] }, ["cited_sections_read"]],
    ["a cited section came back unknown", { toolCalls: [orderDetails, { toolName: "getPolicySection", input: { id: "refunds" }, output: { error: "unknown_section" } }] }, ["cited_sections_read"]],
    ["the Draft never read the order", { toolCalls: [section("refunds")] }, ["order_facts_read"]],
    ["it has no reply", { reply: null }, ["no_unbacked_promises"]],
    ["its reply promises too much", { reasonCodes: ["mutating_action", "unbacked_commitment"] }, ["no_unbacked_promises"]],
    ["its reply isn't backed by the order", { reasonCodes: ["mutating_action", "ungrounded_reply"] }, ["no_unbacked_promises"]],
    ["confidence fell below the threshold", { confidence: 0.84 }, ["confident"]],
    ["Classify failed", { confidence: null }, ["confident"]],
    ["the thread was cut", { reasonCodes: ["mutating_action", "history_truncated"] }, ["whole_thread_read"]],
    ["an email was cut", { reasonCodes: ["mutating_action", "body_truncated"] }, ["whole_thread_read"]],
  ])("leaves out what a Run didn't pass when %s", (_, over, missing) => {
    expect(ids(run(over))).toEqual(ALL.filter((id) => !missing.includes(id)));
  });

  it("counts a confidence exactly at the threshold as above it, as routing does", () => {
    expect(ids(run({ confidence: 0.85 }))).toContain("confident");
  });
});
