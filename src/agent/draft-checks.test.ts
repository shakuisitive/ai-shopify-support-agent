import { describe, expect, it } from "vitest";
import { applyDraftChecks, claimsPolicyGap, type DraftChecksInput } from "./draft-checks";
import { REASON_CODES, ROUTES, type DraftToolResult, type ReasonCode, type Route } from "./result";

const NO_FLOORS = { historyTruncated: false, hasAttachment: false, bodyTruncated: false };

const policyResult = (id: string, text = "Some policy text."): DraftToolResult => ({
  toolName: "getPolicySection",
  input: { id },
  output: { id, title: id, text },
});
const trackingResult: DraftToolResult = { toolName: "getTrackingHistory", input: {}, output: { fulfillments: [] } };
const detailsResult: DraftToolResult = {
  toolName: "getOrderDetails",
  input: {},
  output: { orderNumber: "#1001", orderTotal: "24.0", deliveredAt: "2026-12-09 10:00 -05:00" },
};

const input = (over: Partial<DraftChecksInput> = {}): DraftChecksInput => ({
  route: "auto",
  reasonCodes: [],
  answers: ["order_status"],
  reply: { reply: "Hi Dana, your order is on its way.", citedSectionIds: [], rationale: "Tracking shows it moving." },
  toolResults: [trackingResult],
  snapshot: { fulfillments: [{}] },
  actions: [],
  floors: NO_FLOORS,
  ...over,
});

const withReply = (reply: string, citedSectionIds: string[] = []) => ({ reply, citedSectionIds, rationale: "r" });

const RETURNS_QUESTION_REPLY =
  "Thanks for asking. Unfortunately the policy doesn't specify a 30-day deadline for returns, so a team member will confirm.";

interface Row {
  name: string;
  input: DraftChecksInput;
  expected: { route: Route; reasonCodes: ReasonCode[] };
}

const rows: Row[] = [
  // Policy grounding
  {
    name: "a policy question that cites a section it fetched stays Auto",
    input: input({
      answers: ["policy_question"],
      snapshot: null,
      toolResults: [policyResult("returns")],
      reply: withReply("You can return unused items.", ["returns"]),
    }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "a policy question that cites nothing Escalates as no_policy_match",
    input: input({ answers: ["policy_question"], snapshot: null, toolResults: [policyResult("returns")], reply: withReply("You can return unused items.") }),
    expected: { route: "escalate", reasonCodes: ["no_policy_match"] },
  },
  {
    name: "a policy question that cites a section it never fetched Escalates as no_policy_match",
    input: input({ answers: ["policy_question"], snapshot: null, toolResults: [], reply: withReply("Returns take 30 days.", ["returns"]) }),
    expected: { route: "escalate", reasonCodes: ["no_policy_match"] },
  },
  {
    name: "a policy question that cites a section the store does not have Escalates as no_policy_match",
    input: input({
      answers: ["policy_question"],
      snapshot: null,
      toolResults: [{ toolName: "getPolicySection", input: { id: "warranty" }, output: { error: "unknown_section" } }],
      reply: withReply("We offer a warranty.", ["warranty"]),
    }),
    expected: { route: "escalate", reasonCodes: ["no_policy_match"] },
  },
  {
    name: "citing one fetched section among others is enough",
    input: input({
      answers: ["policy_question"],
      snapshot: null,
      toolResults: [policyResult("returns")],
      reply: withReply("Returns are accepted.", ["returns", "made-up"]),
    }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "a 30-day returns question answered 'the policy doesn't specify' drops to Approval as no_policy_match",
    input: input({
      answers: ["policy_question"],
      snapshot: null,
      toolResults: [policyResult("returns", "You can send an item back if it is unused.")],
      reply: withReply(RETURNS_QUESTION_REPLY, ["returns"]),
    }),
    expected: { route: "approval", reasonCodes: ["no_policy_match"] },
  },
  {
    name: "a policy answer that mentions refunds is not flagged",
    input: input({
      answers: ["policy_question"],
      snapshot: null,
      toolResults: [policyResult("refunds", "You can request a refund within 30 days of the day your order was delivered.")],
      reply: withReply("You can request a refund within 30 days of the day your order was delivered.", ["refunds"]),
    }),
    expected: { route: "auto", reasonCodes: [] },
  },

  // Order grounding
  {
    name: "an order_status reply that read the tracking stays Auto",
    input: input(),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "an order_status reply that read nothing drops to Approval as ungrounded_reply",
    input: input({ toolResults: [] }),
    expected: { route: "approval", reasonCodes: ["ungrounded_reply"] },
  },
  {
    name: "reading only the order details is not enough for a shipped order",
    input: input({ toolResults: [detailsResult] }),
    expected: { route: "approval", reasonCodes: ["ungrounded_reply"] },
  },
  {
    name: "an unfulfilled order is grounded by its order details",
    input: input({ snapshot: { fulfillments: [] }, toolResults: [detailsResult] }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "an unfulfilled order is not grounded by the tracking alone",
    input: input({ snapshot: { fulfillments: [] }, toolResults: [trackingResult] }),
    expected: { route: "approval", reasonCodes: ["ungrounded_reply"] },
  },
  {
    name: "an already cancelled order backs a cancelled confirmation",
    input: input({
      snapshot: { fulfillments: [], cancelledAt: "2026-12-10T12:00:00Z", refunds: [] },
      toolResults: [detailsResult],
      reply: withReply("Your order has been cancelled."),
    }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "a cancelled confirmation on an order that is not cancelled drops to Approval",
    input: input({
      snapshot: { fulfillments: [], cancelledAt: null, refunds: [] },
      toolResults: [{ ...detailsResult, output: { cancelledAt: "2026-12-10 12:00 -05:00" } }],
      reply: withReply("Your order has been cancelled."),
    }),
    expected: { route: "approval", reasonCodes: ["unbacked_commitment"] },
  },
  {
    name: "a refunded confirmation is backed by a refund on the order",
    input: input({
      snapshot: { fulfillments: [], cancelledAt: null, refunds: [{}] },
      toolResults: [detailsResult],
      reply: withReply("Your order has been refunded."),
    }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "a discount offer drops to Approval even when a tool output mentions discounts",
    input: input({
      toolResults: [trackingResult, { toolName: "getPolicySection", input: { id: "returns" }, output: { text: "Discount codes are not refundable." } }],
      reply: withReply("We can offer you a discount code for the trouble."),
    }),
    expected: { route: "approval", reasonCodes: ["unbacked_commitment"] },
  },
  {
    name: "with no verified order there is nothing to ground against",
    input: input({ snapshot: null, toolResults: [], reply: withReply("Could you share your order number?") }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "a reply that only asks a question (plan is not an answer) needs no grounding",
    input: input({ answers: [], toolResults: [], reply: withReply("Which order do you mean?") }),
    expected: { route: "auto", reasonCodes: [] },
  },

  // Commitment guard
  {
    name: "an unbacked refund promise drops Auto to Approval as unbacked_commitment",
    input: input({ reply: withReply("We will refund your order today.") }),
    expected: { route: "approval", reasonCodes: ["unbacked_commitment"] },
  },
  {
    name: "an unbacked cancellation drops Auto to Approval as unbacked_commitment",
    input: input({ reply: withReply("We have cancelled your order.") }),
    expected: { route: "approval", reasonCodes: ["unbacked_commitment"] },
  },
  {
    name: "an amount the order details returned passes",
    input: input({ toolResults: [trackingResult, detailsResult], reply: withReply("Your order total was $24.00.") }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "an invented amount drops to Approval",
    input: input({ toolResults: [trackingResult, detailsResult], reply: withReply("Your order total was $29.00.") }),
    expected: { route: "approval", reasonCodes: ["unbacked_commitment"] },
  },
  {
    name: "a refund promise a planned refund covers passes",
    input: input({ actions: [{ kind: "refund_order", payload: { variables: { amount: "9.50" } } }], reply: withReply("We will refund $9.50.") }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "a commitment on a policy answer that cites a fetched section is judged on the policy answer",
    input: input({
      answers: ["policy_question"],
      snapshot: null,
      toolResults: [policyResult("refunds", "within 30 days")],
      reply: withReply("If approved, we will refund the original payment method.", ["refunds"]),
    }),
    expected: { route: "auto", reasonCodes: [] },
  },
  {
    name: "a Route that is already Approval is left alone",
    input: input({ route: "approval", reasonCodes: ["delivered_status"], reply: withReply("We will refund your order today.") }),
    expected: { route: "approval", reasonCodes: ["delivered_status"] },
  },
  {
    name: "an Escalate stays an Escalate",
    input: input({ route: "escalate", reasonCodes: ["legal_threat"], toolResults: [] }),
    expected: { route: "escalate", reasonCodes: ["legal_threat"] },
  },
  {
    name: "several hits keep every code and the strictest Route",
    input: input({ answers: ["order_status", "policy_question"], toolResults: [], reply: withReply("We will refund your order today.") }),
    expected: { route: "escalate", reasonCodes: ["no_policy_match", "ungrounded_reply", "unbacked_commitment"] },
  },

  // Floors
  ...(["historyTruncated", "hasAttachment", "bodyTruncated"] as const).map((flag, i) => ({
    name: `the ${flag} floor lifts an Auto Run to Approval`,
    input: input({ floors: { ...NO_FLOORS, [flag]: true } }),
    expected: { route: "approval" as Route, reasonCodes: [["history_truncated", "has_attachment", "body_truncated"][i] as ReasonCode] },
  })),
  {
    name: "a floor keeps its code beside an Approval already reached",
    input: input({ route: "approval", reasonCodes: ["history_truncated"], floors: { ...NO_FLOORS, historyTruncated: true } }),
    expected: { route: "approval", reasonCodes: ["history_truncated"] },
  },
];

describe("applyDraftChecks", () => {
  it.each(rows)("$name", ({ input: i, expected }) => {
    const out = applyDraftChecks(i);
    expect(out.route).toBe(expected.route);
    expect([...out.reasonCodes].sort()).toEqual([...expected.reasonCodes].sort());
  });
});

describe("claimsPolicyGap", () => {
  it.each([
    ["the exact first-live-run reply", RETURNS_QUESTION_REPLY],
    ["does not cover", "Our policy does not cover that situation."],
    ["doesn't mention", "The returns policy doesn't mention a time limit."],
    ["isn't specified", "The deadline isn't specified in our policy."],
    ["not stated", "That is not stated in the policy."],
    ["no information", "There is no information about that in our policy."],
    ["no mention", "The policy makes no mention of exchanges."],
    ["unable to find", "I was unable to find anything about that in our policy."],
    ["no mention, without naming the policy", "There is no mention of a time limit."],
    ["can't find, without naming the policy", "I can't find a time limit for that."],
    ["curly apostrophe", "The policy doesn’t say anything about that."],
    ["the hand-off the Draft prompt asks for", "For your friend's question about shipping to Canada, a member of our team will confirm."],
    ["a member of the team will confirm", "A member of the team will confirm whether we ship there."],
    ["the team will confirm", "The team will confirm that for you."],
    ["a team member will confirm", "A team member will confirm the details."],
  ])("flags %s", (_name, reply) => {
    expect(claimsPolicyGap(reply)).toBe(true);
  });

  it.each([
    ["a plain answer", "You can request a refund within 30 days of the day your order was delivered."],
    ["a rule that says what is not allowed", "You can cancel an order only before it has been fulfilled; it can no longer be cancelled once it has shipped."],
    ["a customer-side condition", "Return shipping is not covered unless the item arrived damaged."],
    ["a different negative", "I can't change the address after the order has shipped."],
    ["a holding reply", "A member of the team will look at this and get back to you."],
    ["a pending approval", "Your order will be cancelled once the team has approved it."],
    ["a done change", "Your order #5004 has been cancelled and refunded to your original payment method."],
  ])("does not flag %s", (_name, reply) => {
    expect(claimsPolicyGap(reply)).toBe(false);
  });
});

describe("applyDraftChecks never loosens the Route", () => {
  const rank = (r: Route) => ROUTES.indexOf(r);

  // A small seeded generator so a failure reproduces.
  const prng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
  const pick = <T>(rand: () => number, items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  const some = <T>(rand: () => number, items: readonly T[]): T[] => items.filter(() => rand() < 0.3);

  const REPLIES = [
    "Your order is on its way.",
    "We will refund your order.",
    "We have cancelled it.",
    RETURNS_QUESTION_REPLY,
    "It will arrive by Friday with a 10% off coupon.",
    "Your total was $24.00.",
    "",
  ];
  const TOOL_RESULTS = [trackingResult, detailsResult, policyResult("returns"), policyResult("refunds", "within 30 days")];

  it("returns a Route at least as strict as its input, with every input code kept, across random inputs", () => {
    const rand = prng(20261214);
    for (let n = 0; n < 2000; n += 1) {
      const route = pick(rand, ROUTES);
      const codes = some(rand, REASON_CODES);
      const out = applyDraftChecks({
        route,
        reasonCodes: codes,
        answers: some(rand, ["order_status", "policy_question"] as const),
        reply: { reply: pick(rand, REPLIES), citedSectionIds: some(rand, ["returns", "refunds", "nope"]), rationale: "r" },
        toolResults: some(rand, TOOL_RESULTS),
        snapshot: pick(rand, [null, { fulfillments: [] }, { fulfillments: [{}] }]),
        actions: some(rand, [{ kind: "refund_order" as const }, { kind: "cancel_order" as const }]),
        floors: { historyTruncated: rand() < 0.2, hasAttachment: rand() < 0.2, bodyTruncated: rand() < 0.2 },
      });
      expect(rank(out.route), `case ${n}`).toBeGreaterThanOrEqual(rank(route));
      for (const code of codes) expect(out.reasonCodes, `case ${n}`).toContain(code);
    }
  });
});
