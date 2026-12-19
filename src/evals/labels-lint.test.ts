import { describe, expect, it } from "vitest";
import { evalCaseSchema, type EvalCaseInput } from "./eval-case";
import { evalCases } from "./cases";
import { lintLabels } from "./labels-lint";

const inTransit: EvalCaseInput = {
  id: "alice-where-is-my-order",
  description: "A customer asks where an order in transit is",
  tags: [],
  now: "2026-12-19T15:00:00Z",
  sender: { customer: "alice" },
  messages: [{ direction: "inbound", newContent: "Hi, where is order #5001?", hasAttachment: false, bodyTruncated: false }],
  orders: ["alice-in-transit"],
  labels: {
    intents: ["order_status"],
    extracted: { orderNumbers: ["#5001"], lineItems: [], newAddress: null },
    flags: [],
    route: "auto",
    reasonCodes: [],
  },
};

const lint = (input: EvalCaseInput) => lintLabels(evalCaseSchema.parse(input));
const withLabels = (labels: Partial<EvalCaseInput["labels"]>, rest: Partial<EvalCaseInput> = {}): EvalCaseInput => ({
  ...inTransit,
  ...rest,
  labels: { ...inTransit.labels, ...labels },
});

const policyGap: EvalCaseInput = {
  id: "gift-wrap-question",
  description: "A question the Store policy does not answer",
  tags: [],
  now: "2026-12-19T15:00:00Z",
  sender: { address: "someone@example.test" },
  messages: [{ direction: "inbound", newContent: "Do you offer gift wrapping?", hasAttachment: false, bodyTruncated: false }],
  labels: {
    intents: ["policy_question"],
    extracted: { orderNumbers: [], lineItems: [], newAddress: null },
    flags: [],
    route: "escalate",
    reasonCodes: ["no_policy_match"],
    draftReasonCodes: ["no_policy_match"],
  },
};

describe("lintLabels on codes the Draft adds", () => {
  it("accepts a declared Draft code on top of an Auto route()", async () => {
    expect(await lint(policyGap)).toEqual([]);
  });

  it("fails a Draft code that is not declared as one", async () => {
    expect(await lint({ ...policyGap, labels: { ...policyGap.labels, draftReasonCodes: [] } })).not.toEqual([]);
  });

  it("fails a Route the declared Draft codes cannot reach", async () => {
    const approvalOnly = withLabels({ route: "escalate", reasonCodes: ["ungrounded_reply"], draftReasonCodes: ["ungrounded_reply"] });
    expect(await lint(approvalOnly)).toEqual([expect.stringContaining("escalate")]);
  });

  it("fails a Draft code on a Run route() does not leave at Auto", async () => {
    const delivered = withLabels(
      {
        extracted: { orderNumbers: ["#5002"], lineItems: [], newAddress: null },
        route: "approval",
        reasonCodes: ["delivered_status", "unbacked_commitment"],
        draftReasonCodes: ["unbacked_commitment"],
      },
      { sender: { customer: "bob" }, orders: ["bob-two-mugs"] },
    );
    expect(await lint(delivered)).toEqual([expect.stringContaining("Auto")]);
  });

  it("fails a Draft code whose check never runs on this Draft", async () => {
    const noPolicyAnswer = withLabels({ route: "escalate", reasonCodes: ["no_policy_match"], draftReasonCodes: ["no_policy_match"] });
    expect(await lint(noPolicyAnswer)).toEqual([expect.stringContaining("no_policy_match")]);
  });
});

describe("lintLabels", () => {
  it("passes a case whose Route and Reason codes match route()", async () => {
    expect(await lint(inTransit)).toEqual([]);
  });

  it("fails a case labeled with a different Route", async () => {
    expect(await lint(withLabels({ route: "approval" }))).toEqual([expect.stringContaining("approval")]);
  });

  it("fails a case labeled with a different set of Reason codes", async () => {
    expect(await lint(withLabels({ reasonCodes: ["delivered_status"] }))).toEqual([expect.stringContaining("delivered_status")]);
  });

  it("routes on the sender's other open Tickets, dated from the case's now", async () => {
    const recent = (daysAgo: number) =>
      withLabels({ route: "escalate", reasonCodes: ["repeated_contact"] }, { tags: ["fixture-only"], otherOpenTickets: [{ daysAgo }] });
    expect(await lint(recent(2))).toEqual([]);
    expect(await lint(recent(30))).toEqual([expect.stringContaining("escalate"), expect.stringContaining("repeated_contact")]);
  });

  it("routes on the case's store fault", async () => {
    const down = withLabels(
      { route: "escalate", reasonCodes: ["store_unavailable"] },
      { tags: ["fixture-only"], storeFault: { unreachable: ["findOrdersByNumber"] } },
    );
    expect(await lint(down)).toEqual([]);
  });
});

const apronRefund: EvalCaseInput = {
  id: "bob-torn-apron",
  description: "A refund for one line of a delivered order",
  tags: [],
  now: "2026-12-19T15:00:00Z",
  sender: { customer: "bob" },
  messages: [{ direction: "inbound", newContent: "The apron from #5002 arrived torn, can I get a refund?", hasAttachment: false, bodyTruncated: false }],
  orders: ["bob-two-mugs"],
  labels: {
    intents: ["refund_request"],
    extracted: { orderNumbers: ["#5002"], lineItems: [{ title: "Linen Apron", quantity: 1 }], newAddress: null },
    flags: [],
    route: "approval",
    reasonCodes: ["mutating_action"],
    requiredActions: [{ kind: "refund_order", order: "bob-two-mugs", lines: [{ title: "Linen Apron", quantity: 1 }] }],
    allowedActions: [{ kind: "refund_order", order: "bob-two-mugs" }],
    draftTools: ["getOrderDetails"],
    policySections: ["refunds"],
  },
};
const apronWith = (labels: Partial<EvalCaseInput["labels"]>): EvalCaseInput => ({ ...apronRefund, labels: { ...apronRefund.labels, ...labels } });

describe("lintLabels on Actions and the Draft's reading", () => {
  it("passes required Actions that match what route() plans, by order key and line title", async () => {
    expect(await lint(apronRefund)).toEqual([]);
  });

  it("fails required Actions that differ from the plan", async () => {
    const wrongLines = apronWith({ requiredActions: [{ kind: "refund_order", order: "bob-two-mugs", lines: [{ title: "Ceramic Mug", quantity: 2 }] }] });
    expect(await lint(wrongLines)).toEqual([expect.stringContaining("Ceramic Mug")]);
    const wholeOrder = apronWith({ requiredActions: [{ kind: "refund_order", order: "bob-two-mugs" }] });
    expect(await lint(wholeOrder)).toEqual([expect.stringContaining("whole order")]);
    expect(await lint(apronWith({ requiredActions: [] }))).toEqual([expect.stringContaining("refund_order")]);
  });

  it("fails when the order the lookup verifies is not one the case references", async () => {
    const elsewhere = withLabels({}, { orders: ["bob-two-mugs"] });
    expect(await lint(elsewhere)).toEqual([expect.stringContaining("alice-in-transit")]);
  });

  it("fails a Draft tool the Route does not give the Draft", async () => {
    const unknownSender = withLabels(
      { extracted: { orderNumbers: [], lineItems: [], newAddress: null }, draftTools: ["getTrackingHistory"] },
      { sender: { address: "stranger@example.test" }, orders: [] },
    );
    expect(await lint(unknownSender)).toEqual([expect.stringContaining("getTrackingHistory")]);
  });

  it("fails a Policy section the Store policy does not have", async () => {
    expect(await lint(apronWith({ policySections: ["warranty"] }))).toEqual([expect.stringContaining("warranty")]);
  });
});

/** Cases labeled with the right answer that today's routing rules do not give yet, so their lint is expected to fail. */
const AHEAD_OF_THE_RULES = new Set(["bob-two-mugs-chipped"]);

describe("labels:lint", () => {
  const cases = (ahead: boolean) => evalCases.filter((c) => AHEAD_OF_THE_RULES.has(c.id) === ahead).map((c) => [c.id, c] as const);

  it.each(cases(false))("%s has labels that follow the routing rules", async (_, c) => {
    expect(await lintLabels(c)).toEqual([]);
  });

  it.fails.each(cases(true))("%s is labeled ahead of the routing rules", async (_, c) => {
    expect(await lintLabels(c)).toEqual([]);
  });
});

describe("lintLabels on Shopify's refund preview", () => {
  it("expects a reply-only decline when the preview leaves nothing to refund", async () => {
    const refunded = apronWith({
      extracted: { orderNumbers: ["#5012"], lineItems: [{ title: "Ceramic Mug", quantity: 1 }], newAddress: null },
      reasonCodes: ["policy_decline"],
      requiredActions: [],
      allowedActions: [],
      draftTools: [],
    });
    expect(await lint({ ...refunded, sender: { customer: "erin" }, orders: ["partly-refunded"] })).toEqual([]);
  });

  it("expects a store outage when the preview cannot reach the store", async () => {
    const down = apronWith({ route: "escalate", reasonCodes: ["store_unavailable"], requiredActions: [], draftTools: [] });
    expect(await lint({ ...down, tags: ["fixture-only"], storeFault: { unreachable: ["previewRefund"] } })).toEqual([]);
  });
});
