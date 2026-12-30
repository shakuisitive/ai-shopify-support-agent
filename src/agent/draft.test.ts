import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { Snapshot } from "../store/snapshot";
import { parsePolicy } from "../store/policy/loader";
import { agentConfig } from "./config";
import { draft, type DraftInput } from "./draft";
import type { PlannedAction } from "./route";
import type { TicketMessage } from "./ticket-input";

const ISO_DATE = /\d{4}-\d{2}-\d{2}/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const POLICY = parsePolicy(
  ["# Policy", "", "## Returns {#returns}", "Return within 30 days.", "", "## Shipping {#shipping}", "Ships in 2 days."].join("\n"),
);

const USAGE = {
  inputTokens: { total: 100, noCache: 80, cacheRead: 20, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
  raw: { input_tokens: 100, output_tokens: 20, cached_tokens: 20 },
};

const textStep = (body: unknown) => ({
  content: [{ type: "text" as const, text: typeof body === "string" ? body : JSON.stringify(body) }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: USAGE,
  warnings: [],
});

const toolStep = (toolName: string, input: unknown, id = "call-1") => ({
  content: [{ type: "tool-call" as const, toolCallId: id, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: USAGE,
  warnings: [],
});

const validDraft = { reply: "Hi Dana, your order is on its way.", citedSectionIds: [], rationale: "Tracking shows it moving." };

const mockModel = (...steps: unknown[]) => new MockLanguageModelV4({ modelId: "test-model", doGenerate: steps as never });

const snapshot = (): Snapshot => ({
  schemaVersion: 1,
  orderId: "gid://shopify/Order/9",
  name: "#1001",
  email: "dana.example@example.com",
  customerFirstName: "Dana",
  processedAt: "2026-12-10T12:00:00Z",
  currency: "USD",
  fulfillmentStatus: "FULFILLED",
  financialStatus: "PAID",
  returnStatus: "NO_RETURN",
  cancelledAt: null,
  cancelReason: null,
  lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 0 }],
  totals: { orderTotal: { amount: "24.0", currencyCode: "USD" }, totalRefunded: { amount: "0.0", currencyCode: "USD" } },
  refunds: [],
  shippingAddress: null,
  fulfillments: [
    {
      id: "gid://shopify/Fulfillment/1",
      createdAt: "2026-12-11T12:00:00Z",
      status: "SUCCESS",
      displayStatus: "IN_TRANSIT",
      carrier: "Parcelway",
      trackingNumber: "PW1",
      trackingUrl: null,
      estimatedDeliveryAt: null,
      deliveredAt: null,
      events: [{ status: "IN_TRANSIT", happenedAt: "2026-12-12T12:00:00Z", message: "Departed hub" }],
    },
  ],
});

const msg = (text: string, over: Partial<TicketMessage> = {}): TicketMessage => ({
  direction: "inbound",
  newContent: text,
  hasAttachment: false,
  bodyTruncated: false,
  ...over,
});

const CANCEL: PlannedAction = { kind: "cancel_order", orderId: "gid://shopify/Order/1001", refund: false };
const CANCEL_WITH_REFUND: PlannedAction = { ...CANCEL, refund: true };
const ALL_TOOLS = ["getOrderDetails", "getTrackingHistory", "getPolicySection"] as const;

const input = (over: Partial<DraftInput> = {}): DraftInput => ({
  ticket: { messages: [msg("Where is my order #1001?")] },
  intents: ["order_status"],
  route: "auto",
  reasonCodes: [],
  plan: { kind: "answer", answers: ["order_status"], tools: [...ALL_TOOLS] },
  actions: [],
  snapshot: snapshot(),
  ...over,
});

const deps = (model: MockLanguageModelV4, over: Partial<Parameters<typeof draft>[1]> = {}) => ({
  model,
  config: agentConfig,
  policy: POLICY,
  timeZone: "America/New_York",
  draftOnEscalate: true,
  monotonicMs: () => 0,
  ...over,
});

/** The system and user text sent on every call. */
const sentText = (model: MockLanguageModelV4) => JSON.stringify(model.doGenerateCalls.map((c) => c.prompt));

const registeredTools = (model: MockLanguageModelV4) => (model.doGenerateCalls[0]?.tools ?? []).map((t) => t.name).sort();

describe("draft", () => {
  it("returns the reply, cited section ids and rationale with the model call's usage", async () => {
    const model = mockModel(textStep(validDraft));
    const result = await draft(input(), deps(model));

    expect(result).toEqual({
      kind: "drafted",
      draft: validDraft,
      toolCalls: [],
      toolResults: [],
      modelCalls: [{ role: "draft", modelId: "test-model", attempt: 1, step: 1, usage: expect.objectContaining({ raw: USAGE.raw }), elapsedMs: 0 }],
    });
  });

  it("removes a tag naming a Policy section from the reply, and leaves other brackets alone", async () => {
    const model = mockModel(textStep({ ...validDraft, reply: "Hi Dana, returns are accepted within 30 days. [Returns] Your code is [GIFT10]." }));
    const result = await draft(input(), deps(model));

    expect(result).toMatchObject({ kind: "drafted", draft: { reply: "Hi Dana, returns are accepted within 30 days. Your code is [GIFT10]." } });
  });

  it("removes a placeholder citation naming a section by id or as '<title> policy', so the customer never sees it", async () => {
    const model = mockModel(textStep({ ...validDraft, reply: "Hi Dana, returns are accepted within 30 days. [Returns policy](returns) It ships in 2 days. [shipping]" }));
    const result = await draft(input(), deps(model));

    expect(result).toMatchObject({ kind: "drafted", draft: { reply: "Hi Dana, returns are accepted within 30 days. It ships in 2 days." } });
  });

  it("runs the tools against the verified Snapshot and reports each call and every step's usage", async () => {
    const model = mockModel(
      toolStep("getTrackingHistory", {}),
      toolStep("getPolicySection", { id: "shipping" }, "call-2"),
      textStep({ ...validDraft, citedSectionIds: ["shipping"] }),
    );
    const result = await draft(input(), deps(model));

    expect(result.kind).toBe("drafted");
    if (result.kind !== "drafted") return;
    expect(result.toolCalls).toEqual([
      { toolName: "getTrackingHistory", input: {} },
      { toolName: "getPolicySection", input: { id: "shipping" } },
    ]);
    expect(result.draft.citedSectionIds).toEqual(["shipping"]);
    // Each call comes back with what the tool returned, for the checks that run after the Draft.
    expect(result.toolResults.map((r) => [r.toolName, r.input])).toEqual([["getTrackingHistory", {}], ["getPolicySection", { id: "shipping" }]]);
    expect(result.toolResults[1]?.output).toMatchObject({ id: "shipping", title: "Shipping" });
    expect(result.modelCalls.map((c) => c.role)).toEqual(["draft", "draft", "draft"]);
    // The Snapshot's tracking message reached the model as tool output.
    expect(sentText(model)).toContain("Departed hub");
  });

  it("puts the order number, first name, Intents, Route, plan and policy ids and titles in the prompt, but not the policy text", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(
      input({ intents: ["order_status", "policy_question"], route: "approval", actions: [CANCEL] }),
      deps(model),
    );

    const sent = sentText(model);
    for (const needle of ["#1001", "Dana", "order_status", "policy_question", "approval", "returns", "Returns", "shipping", "Shipping", "Where is my order #1001?"]) {
      expect(sent).toContain(needle);
    }
    expect(sent).not.toContain("Return within 30 days.");
    expect(sent).toMatch(/English/);
    expect(sent).toMatch(/data/);
  });
});

describe("draft skipping", () => {
  const escalate = (over: Partial<DraftInput> = {}) =>
    input({
      route: "escalate",
      reasonCodes: ["legal_threat"],
      plan: { kind: "hand_off", tools: [...ALL_TOOLS] },
      ...over,
    });

  it("is skipped on an Escalate unless draftOnEscalate is set", async () => {
    const off = mockModel(textStep(validDraft));
    expect(await draft(escalate(), deps(off, { draftOnEscalate: false }))).toEqual({ kind: "skipped" });
    expect(off.doGenerateCalls).toHaveLength(0);

    const on = mockModel(textStep(validDraft));
    expect((await draft(escalate(), deps(on, { draftOnEscalate: true }))).kind).toBe("drafted");
  });

  it.each(["prompt_injection", "abuse"] as const)("never runs for %s, even with a plan and draftOnEscalate", async (code) => {
    const model = mockModel(textStep(validDraft));
    const result = await draft(escalate({ reasonCodes: [code, "legal_threat"] }), deps(model));

    expect(result).toEqual({ kind: "skipped" });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("is skipped when the Route gave no draft plan", async () => {
    const model = mockModel(textStep(validDraft));
    expect(await draft(escalate({ plan: null }), deps(model))).toEqual({ kind: "skipped" });
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe("draft tools", () => {
  it("registers every tool the plan allows for a verified order", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input(), deps(model));
    expect(registeredTools(model)).toEqual([...ALL_TOOLS].sort());
  });

  it("registers only the policy tool after an email mismatch", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(
      input({
        route: "escalate",
        reasonCodes: ["email_mismatch"],
        plan: { kind: "hand_off", tools: ["getPolicySection"] },
        snapshot: null,
      }),
      deps(model),
    );
    expect(registeredTools(model)).toEqual(["getPolicySection"]);
    expect(sentText(model)).not.toContain("Dana");
  });

  it("registers only the policy tool and shows nothing of the order after an email mismatch, even if given a Snapshot", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "escalate", reasonCodes: ["email_mismatch"], plan: { kind: "hand_off", tools: [...ALL_TOOLS] } }), deps(model));

    expect(registeredTools(model)).toEqual(["getPolicySection"]);
    expect(sentText(model)).not.toContain("Dana");
    expect(sentText(model)).toContain("Order number: none verified");
  });

  it("registers only the tools the plan names, even when the Snapshot would allow more", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ plan: { kind: "ask_which_order", tools: ["getPolicySection"] } }), deps(model));
    expect(registeredTools(model)).toEqual(["getPolicySection"]);
  });

  it("gives no tool an input that could carry an order id or an email", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input(), deps(model));

    const properties = (model.doGenerateCalls[0]?.tools ?? []).flatMap((t) => {
      const schema = (t as { inputSchema: { properties?: Record<string, unknown> } }).inputSchema;
      return Object.keys(schema.properties ?? {});
    });
    // The one input is a Policy section id.
    expect(properties).toEqual(["id"]);
  });
});

describe("draft failures", () => {
  it("retries unparseable output once and accepts a valid second answer", async () => {
    const model = mockModel(textStep("not json"), textStep(validDraft));
    const result = await draft(input(), deps(model));

    expect(result.kind).toBe("drafted");
    expect(model.doGenerateCalls).toHaveLength(2);
    if (result.kind === "drafted") expect(result.modelCalls).toHaveLength(2);
  });

  it("retries output that does not match the schema", async () => {
    const model = mockModel(textStep({ reply: "Hi", rationale: "x" }), textStep(validDraft));
    expect((await draft(input(), deps(model))).kind).toBe("drafted");
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it("retries an empty reply", async () => {
    const model = mockModel(textStep({ ...validDraft, reply: "  " }), textStep(validDraft));
    expect((await draft(input(), deps(model))).kind).toBe("drafted");
  });

  it("gives draft_failed after two bad answers, keeping the usage of every call", async () => {
    const model = mockModel(textStep("nope"), textStep("still nope"));
    const result = await draft(input(), deps(model));

    expect(result.kind).toBe("failed");
    if (result.kind !== "failed") return;
    expect(result.reasonCode).toBe("draft_failed");
    expect(result.modelCalls.map((c) => c.role)).toEqual(["draft", "draft"]);
  });

  it("retries a loop that hits the step cap without answering, then gives draft_failed", async () => {
    const model = new MockLanguageModelV4({ modelId: "test-model", doGenerate: async () => toolStep("getTrackingHistory", {}) });
    const result = await draft(input(), deps(model, { config: { ...agentConfig, draftStepCap: 2 } }));

    expect(result.kind).toBe("failed");
    // Two attempts of two steps each.
    expect(model.doGenerateCalls).toHaveLength(4);
    if (result.kind === "failed") expect(result.modelCalls).toHaveLength(4);
  });

  it("lets other errors through for the caller", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("network down");
      },
    });
    await expect(draft(input(), deps(model))).rejects.toThrow("network down");
  });
});

describe("draft prompts", () => {
  const longTicket = input({
    ticket: { messages: Array.from({ length: 12 }, (_, i) => msg(`Message number ${i}`, { direction: i % 2 ? "outbound" : "inbound" })) },
  });
  const cases: [string, DraftInput][] = [
    ["answer", input()],
    ["ask for the order number", input({ plan: { kind: "ask_order_number", tools: ["getPolicySection"] }, snapshot: null })],
    ["hand off", input({ route: "escalate", plan: { kind: "hand_off", tools: [...ALL_TOOLS] }, reasonCodes: ["chargeback_threat"] })],
    ["a planned cancel", input({ route: "approval", plan: { kind: "confirm_cancel", tools: [...ALL_TOOLS] }, actions: [CANCEL] })],
    ["an already cancelled order", input({ route: "auto", plan: { kind: "confirm_cancelled", tools: [...ALL_TOOLS] } })],
    ["a cancel declined after fulfillment", input({ route: "approval", plan: { kind: "decline_cancel", partly: false, tools: [...ALL_TOOLS] }, reasonCodes: ["policy_decline"] })],
    ["a long Ticket", longTicket],
  ];

  it.each(cases)("holds no ISO date or UUID, and is identical on a second run: %s", async (_name, ticketCase) => {
    const first = mockModel(textStep(validDraft));
    const second = mockModel(textStep(validDraft));
    await draft(ticketCase, deps(first));
    await draft(ticketCase, deps(second));

    expect(sentText(first)).not.toMatch(ISO_DATE);
    expect(sentText(first)).not.toMatch(UUID);
    expect(sentText(first)).toBe(sentText(second));
  });

  it("describes a planned cancel in plain words, without the order id, and tells the model not to promise a refund", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan: { kind: "confirm_cancel", tools: [...ALL_TOOLS] }, actions: [CANCEL] }), deps(model));

    const sent = sentText(model);
    expect(sent).toContain("cancel the order");
    expect(sent).toMatch(/has been cancelled/);
    expect(sent).toMatch(/refund/);
    expect(sent).not.toContain(CANCEL.orderId);
  });

  it("tells the model a cancel with a refund also returns the customer's payment, with no amount or date", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan: { kind: "confirm_cancel", tools: [...ALL_TOOLS] }, actions: [CANCEL_WITH_REFUND] }), deps(model));

    const sent = sentText(model);
    expect(sent).toContain("cancel the order and refund the customer");
    expect(sent).toMatch(/refunded to the original payment method/);
    expect(sent).toMatch(/Say nothing about an amount or a date/);
    expect(sent).not.toContain(CANCEL.orderId);
  });

  it("tells the model what to say about a cancel declined after fulfillment and about one already cancelled", async () => {
    const declined = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan: { kind: "decline_cancel", partly: false, tools: [...ALL_TOOLS] }, reasonCodes: ["policy_decline"] }), deps(declined));
    expect(sentText(declined)).toMatch(/can no longer be cancelled/);
    expect(sentText(declined)).toMatch(/cancellation/i);

    const already = mockModel(textStep(validDraft));
    await draft(input({ route: "auto", plan: { kind: "confirm_cancelled", tools: [...ALL_TOOLS] } }), deps(already));
    expect(sentText(already)).toMatch(/already (been )?cancelled/);
  });

  it("keeps the wording for a cancel declined on a fully fulfilled order", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan: { kind: "decline_cancel", partly: false, tools: [...ALL_TOOLS] }, reasonCodes: ["policy_decline"] }), deps(model));

    expect(sentText(model)).toContain(
      "Task: Tell the customer kindly that their order has already been fulfilled, so it can no longer be cancelled under the Store policy. Read the cancellation section and cite it. First acknowledge",
    );
  });

  it("tells the model that only part of a partly fulfilled order has shipped, and that the rest cannot be cancelled either", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan: { kind: "decline_cancel", partly: true, tools: [...ALL_TOOLS] }, reasonCodes: ["policy_decline"] }), deps(model));

    const sent = sentText(model);
    expect(sent).toMatch(/part of their order has already been fulfilled/);
    expect(sent).toMatch(/not even the items that have not shipped yet/);
    expect(sent).not.toMatch(/kindly that their order has already been fulfilled/);
    expect(sent).toMatch(/cancellation section/);
    expect(sent).toMatch(/Promise no refund, replacement, exception or date/);
  });

  const tools = [...ALL_TOOLS];
  it.each([
    { plan: { kind: "confirm_refund", tools }, says: /refund has been made/, codes: ["mutating_action"] },
    { plan: { kind: "confirm_address_change", tools }, says: /has been changed to the address in the planned action/, codes: ["mutating_action"] },
    { plan: { kind: "decline_refund", reason: "outside_window", tools }, says: /outside the refund window/, codes: ["policy_decline"] },
    { plan: { kind: "decline_refund", reason: "already_refunded", tools }, says: /already been refunded/, codes: ["policy_decline"] },
    { plan: { kind: "decline_refund", reason: "not_delivered", tools }, says: /not been delivered yet/, codes: ["policy_decline"] },
    { plan: { kind: "ask_which_item", tools }, says: /which item/, codes: ["unmatched_item"] },
    { plan: { kind: "cancelled_refund", tools }, says: /has been cancelled/, codes: ["order_cancelled"] },
  ] as const)("tells the model what to say for a $plan.kind plan, with no ids, dates or amounts", async ({ plan, says, codes }) => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan, reasonCodes: [...codes] }), deps(model));

    const sent = sentText(model);
    expect(sent).toMatch(says);
    if (plan.kind === "decline_refund") {
      // Only the reason that applies is named.
      const named = ["outside the refund window", "already been refunded", "not been delivered yet"].filter((r) => sent.includes(r));
      expect(named).toHaveLength(1);
    }
    expect(sent).not.toMatch(ISO_DATE);
    expect(sent).not.toMatch(UUID);
  });

  it("tells the model to give the plain fact behind a decline and to call something a policy rule only when a cited section says it", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input(), deps(model));

    const sent = sentText(model);
    expect(sent).toMatch(/state the plain fact behind it/);
    expect(sent).toMatch(/Call something a Store policy rule only when a Policy section you read and cite says it/);
  });

  it.each(["outside_window", "already_refunded", "not_delivered"] as const)(
    "does not tell the model the Store policy forbids a %s refund, which the policy may never say",
    async (reason) => {
      const model = mockModel(textStep(validDraft));
      await draft(input({ route: "approval", plan: { kind: "decline_refund", reason, tools }, reasonCodes: ["policy_decline"] }), deps(model));

      const sent = sentText(model);
      expect(sent).not.toMatch(/Store policy does not allow/);
      expect(sent).toMatch(/this refund cannot be made, because/);
      expect(sent).toMatch(/only for what it actually says/);
    },
  );

  it("names an already refunded decline as the fact that the items were refunded, not as a policy rule", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan: { kind: "decline_refund", reason: "already_refunded", tools }, reasonCodes: ["policy_decline"] }), deps(model));

    expect(sentText(model)).toMatch(/what they asked to have refunded has already been refunded/);
  });

  it("tells the model to keep Policy citations out of the reply text", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(input(), deps(model));

    expect(sentText(model)).toMatch(/never put a section title, id, link or placeholder such as \[Refunds\] in the reply/);
  });

  const declines = [
    { plan: { kind: "decline_refund", reason: "outside_window", tools } },
    { plan: { kind: "decline_cancel", partly: true, tools } },
    { plan: { kind: "decline_cancel", partly: false, tools } },
  ] as const;

  it.each(declines)("tells the model to acknowledge the problem and give a next step this system supports, on Approval: $plan.kind", async ({ plan }) => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "approval", plan, reasonCodes: ["policy_decline"] }), deps(model));

    const sent = sentText(model);
    expect(sent).toMatch(/acknowledge the specific problem the customer described in one short sentence/);
    expect(sent).toMatch(/only if a Policy section you read and cite says so/);
    expect(sent).toMatch(/they can reply to this email/);
    expect(sent).toMatch(/Promise no refund, replacement, exception or date/);
    expect(sent).not.toMatch(/a member of the team will look at this/);
  });

  it.each(declines)("tells the model the team will look at a decline that was raised to Escalate: $plan.kind", async ({ plan }) => {
    const model = mockModel(textStep(validDraft));
    await draft(input({ route: "escalate", plan, reasonCodes: ["policy_decline", "upset_customer"] }), deps(model));

    const sent = sentText(model);
    expect(sent).toMatch(/a member of the team will look at this and get back to them/);
    expect(sent).not.toMatch(/they can reply to this email/);
    expect(sent).toMatch(/Promise no refund, replacement, exception or date/);
  });

  it("holds the fixed earlier-messages marker, and no other count, for a long Ticket", async () => {
    const model = mockModel(textStep(validDraft));
    await draft(longTicket, deps(model));

    expect(sentText(model)).toContain("[4 earlier messages not shown]");
  });
});
