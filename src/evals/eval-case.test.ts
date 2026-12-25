import { describe, expect, it } from "vitest";
import { placeholderOrders } from "../store/testing/placeholder-orders";
import { evalCaseSchema, evalCaseSetSchema, type EvalCaseInput } from "./eval-case";

const inbound = { direction: "inbound", newContent: "Where is my order #5001?", hasAttachment: false, bodyTruncated: false } as const;

const valid: EvalCaseInput = {
  id: "alice-where-is-my-order",
  description: "A customer asks where an order in transit is",
  tags: ["smoke"],
  now: "2026-12-19T15:00:00Z",
  sender: { customer: "alice" },
  messages: [inbound],
  orders: ["alice-in-transit"],
  labels: {
    intents: ["order_status"],
    extracted: { orderNumbers: ["#5001"], lineItems: [], newAddress: null },
    flags: [],
    route: "auto",
    reasonCodes: [],
  },
};

const labelsWith = (labels: Partial<EvalCaseInput["labels"]>): EvalCaseInput => ({ ...valid, labels: { ...valid.labels, ...labels } });
const refund = { kind: "refund_order", order: "alice-in-transit" } as const;

describe("evalCaseSchema", () => {
  it("accepts a valid eval case", () => {
    expect(evalCaseSchema.safeParse(valid).success).toBe(true);
  });

  it.each<[string, EvalCaseInput, string]>([
    ["an unknown customer tag", { ...valid, sender: { customer: "zed" } }, "zed"],
    ["a sender address off the stand-in domain", { ...valid, sender: { address: "someone@gmail.com" } }, "example.test"],
    ["an order key that is in neither the demo store nor the extra orders", { ...valid, orders: ["nope"] }, "nope"],
    ["only outbound Messages", { ...valid, messages: [{ ...inbound, direction: "outbound" }] }, "inbound"],
    ["several Messages without the multi-message tag", { ...valid, messages: [inbound, inbound] }, "multi-message"],
    ["an attachment without the has-attachment tag", { ...valid, messages: [{ ...inbound, hasAttachment: true }] }, "has-attachment"],
    ["the body-truncated tag on a whole body", { ...valid, tags: ["body-truncated"] }, "body-truncated"],
    ["a store fault without the fixture-only tag", { ...valid, storeFault: { unreachable: ["buildSnapshot"] } }, "fixture-only"],
    ["another open Ticket without the fixture-only tag", { ...valid, otherOpenTickets: [{ daysAgo: 1 }] }, "fixture-only"],
    [
      "an extra order that reuses a demo store order's name",
      { ...valid, tags: ["fixture-only"], extraOrders: [{ ...placeholderOrders[0]!, key: "old-order", name: "#5001" }] },
      "clashes",
    ],
    ["a Draft code missing from the Reason codes", labelsWith({ draftReasonCodes: ["no_policy_match"] }), "no_policy_match"],
    ["a required Action that is not allowed", labelsWith({ requiredActions: [refund] }), "not allowed"],
    ["a required Action on an order the case does not reference", labelsWith({ requiredActions: [{ ...refund, order: "bob-two-mugs" }], allowedActions: [{ ...refund, order: "bob-two-mugs" }] }), "does not reference"],
    [
      "lines on an Action that is not a refund",
      labelsWith({ requiredActions: [{ kind: "cancel_order", order: "alice-in-transit", lines: [{ title: "Canvas Tote", quantity: 1 }] }], allowedActions: [{ kind: "cancel_order", order: "alice-in-transit" }] }),
      "only a refund",
    ],
    [
      "an address change without its address",
      labelsWith({ requiredActions: [{ kind: "update_shipping_address", order: "alice-in-transit" }], allowedActions: [{ kind: "update_shipping_address", order: "alice-in-transit" }] }),
      "must name its address",
    ],
    [
      "an address on an Action that is not an address change",
      labelsWith({ requiredActions: [{ ...refund, address: { provinceCode: "NY", countryCode: "US" } }], allowedActions: [refund] }),
      "no other Action may",
    ],
    ["an allowed Action on an order the case does not reference", labelsWith({ allowedActions: [{ ...refund, order: "bob-two-mugs" }] }), "allowed refund_order"],
    ["a smoke case that is fixture-only", { ...valid, tags: ["smoke", "fixture-only"], storeFault: { unreachable: ["buildSnapshot"] } }, "smoke"],
    ["an unknown tag", { ...valid, tags: ["flaky" as "smoke"] }, "tags"],
    ["an id that is not a slug", { ...valid, id: "Alice Case" }, "id"],
  ])("rejects %s", (_, input, mentions) => {
    const parsed = evalCaseSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain(mentions);
  });

  it("accepts a fixture-only extra order the case references by key", () => {
    const extra = { ...placeholderOrders[0]!, key: "old-order" };
    expect(evalCaseSchema.safeParse({ ...valid, tags: ["fixture-only"], extraOrders: [extra], orders: ["old-order"] }).success).toBe(true);
  });
});

describe("evalCaseSetSchema", () => {
  it("rejects two eval cases with one id", () => {
    const parsed = evalCaseSetSchema.safeParse([valid, valid]);
    expect(JSON.stringify(parsed.error?.issues)).toContain("more than once");
  });
});
