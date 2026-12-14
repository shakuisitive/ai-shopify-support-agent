import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { SharedFulfillment, SharedOrder } from "../evals/orders";
import { StoreError } from "../store/errors";
import { createFakeStore } from "../store/fake";
import { parsePolicy } from "../store/policy/loader";
import type { Store } from "../store/snapshot";
import { runAgent, type AgentDeps } from "./run-agent";
import { UNHANDLED_INTENT_CODE, type Intent, type ModelFlag } from "./result";
import type { TicketInput, TicketMessage } from "./ticket-input";

const ZONE = "America/New_York";
const NOW = new Date("2026-12-14T15:00:00Z");
const SENDER = "dana.example@example.com";
const TICKET_ID = "0192f3a4-5b6c-7d8e-9f01-23456789abcd";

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

const toolStep = (toolName: string, input: unknown) => ({
  content: [{ type: "tool-call" as const, toolCallId: "call-1", toolName, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: USAGE,
  warnings: [],
});

const classification = (over: { intents?: Intent[]; confidence?: number; orderNumbers?: string[]; flags?: ModelFlag[] } = {}) =>
  textStep({
    intents: over.intents ?? ["order_status"],
    confidence: over.confidence ?? 0.95,
    extracted: { orderNumbers: over.orderNumbers ?? ["#9001"], lineItems: [], newAddress: null },
    flags: over.flags ?? [],
  });

const reply: { reply: string; citedSectionIds: string[]; rationale: string } = {
  reply: "Hi Dana, your order is on its way.",
  citedSectionIds: [],
  rationale: "Tracking shows it moving.",
};
const draftStep = (over: Partial<typeof reply> = {}) => textStep({ ...reply, ...over });

const mockModel = (...steps: unknown[]) => new MockLanguageModelV4({ modelId: "test-model", doGenerate: steps as never });

const fulfillment = (over: Partial<SharedFulfillment> = {}): SharedFulfillment => ({
  id: "gid://shopify/Fulfillment/9001",
  status: "SUCCESS",
  displayStatus: "IN_TRANSIT",
  carrier: "Parcelway",
  trackingNumber: "PW1",
  trackingUrl: null,
  estimatedDeliveryAt: null,
  created: { daysAgo: 3 },
  delivered: null,
  events: [{ status: "IN_TRANSIT", at: { daysAgo: 1 }, message: "Departed hub" }],
  ...over,
});

const order = (n: number, over: Partial<SharedOrder> = {}): SharedOrder => ({
  id: `gid://shopify/Order/${n}`,
  name: `#${n}`,
  email: SENDER,
  customerFirstName: "Dana",
  processedDaysAgo: 5,
  currency: "USD",
  lineItems: [{ id: `gid://shopify/LineItem/${n}`, title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1 }],
  total: "24.0",
  totalRefunded: "0.0",
  fulfillmentStatus: "FULFILLED",
  fulfillments: [fulfillment()],
  ...over,
});

const message = (text: string, over: Partial<TicketMessage> = {}): TicketMessage => ({
  direction: "inbound",
  newContent: text,
  hasAttachment: false,
  bodyTruncated: false,
  ...over,
});

const ticket = (over: Partial<TicketInput> = {}): TicketInput => ({
  ticketId: TICKET_ID,
  senderEmail: SENDER,
  messages: [message("Where is my order #9001?")],
  otherOpenTickets: [],
  ...over,
});

let actionCount = 0;
const deps = (model: MockLanguageModelV4, over: Partial<AgentDeps> = {}): AgentDeps => ({
  store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001)] }),
  model,
  now: NOW,
  timeZone: ZONE,
  newActionId: () => `action-${(actionCount += 1)}`,
  policy: POLICY,
  draftOnEscalate: true,
  ...over,
});

const sentText = (model: MockLanguageModelV4) => JSON.stringify(model.doGenerateCalls.map((c) => c.prompt));

describe("runAgent: order_status", () => {
  it("answers an order in transit as Auto, with the Snapshot, reply, tool calls and every model call", async () => {
    const model = mockModel(classification(), toolStep("getTrackingHistory", {}), draftStep());
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({
      outcome: "completed",
      retryable: false,
      intents: ["order_status"],
      confidence: 0.95,
      extracted: { orderNumbers: ["#9001"] },
      flags: [],
      route: "auto",
      reasonCodes: [],
      actions: [],
      draft: reply,
      toolCalls: [{ toolName: "getTrackingHistory", input: {} }],
    });
    expect(result.snapshot?.name).toBe("#9001");
    expect(result.modelCalls.map((c) => [c.role, c.modelId])).toEqual([
      ["classify", "test-model"],
      ["draft", "test-model"],
      ["draft", "test-model"],
    ]);
    expect(result.modelCalls[0]?.usage).toMatchObject({ raw: USAGE.raw });
  });

  it("sends a delivered order to Approval", async () => {
    const delivered = order(9001, {
      fulfillments: [fulfillment({ displayStatus: "DELIVERED", delivered: { daysAgo: 2 }, events: [{ status: "DELIVERED", at: { daysAgo: 2 }, message: null }] })],
    });
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(
      ticket(),
      deps(model, { store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [delivered] }) }),
    );

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"], outcome: "completed" });
  });

  it("asks for the order number as Auto when the order does not exist, revealing nothing", async () => {
    const model = mockModel(classification({ orderNumbers: ["#4242"] }), draftStep({ reply: "Hi, what is your order number?" }));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "auto", reasonCodes: [], snapshot: null, draft: { reply: "Hi, what is your order number?" } });
  });

  it("lifts a low-confidence Auto to Approval", async () => {
    const model = mockModel(classification({ confidence: 0.4 }), draftStep());
    expect(await runAgent(ticket(), deps(model))).toMatchObject({ route: "approval", reasonCodes: ["low_confidence"] });
  });
});

describe("runAgent: policy_question and other", () => {
  it("answers a policy question that names no order without reading any order", async () => {
    const model = mockModel(
      classification({ intents: ["policy_question"], orderNumbers: [] }),
      toolStep("getPolicySection", { id: "returns" }),
      draftStep({ reply: "Returns are accepted for 30 days.", citedSectionIds: ["returns"] }),
    );
    const result = await runAgent(ticket({ messages: [message("What is your returns policy?")] }), deps(model));

    expect(result).toMatchObject({
      route: "auto",
      snapshot: null,
      toolCalls: [{ toolName: "getPolicySection", input: { id: "returns" } }],
      draft: { citedSectionIds: ["returns"] },
    });
  });

  it("Escalates other alone as other_intent, with a holding reply when draftOnEscalate is set", async () => {
    const model = mockModel(classification({ intents: ["other"], orderNumbers: [] }), draftStep({ reply: "A team member will be in touch." }));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["other_intent"], outcome: "completed", draft: { reply: "A team member will be in touch." } });
  });

  it("makes no Draft call for an Escalate when draftOnEscalate is off", async () => {
    const model = mockModel(classification({ intents: ["other"], orderNumbers: [] }), draftStep());
    const result = await runAgent(ticket(), deps(model, { draftOnEscalate: false }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["other_intent"], draft: null });
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});

describe("runAgent: Escalate paths that need no Action", () => {
  it.each([
    ["legal", "legal_threat"],
    ["chargeback", "chargeback_threat"],
    ["upset", "upset_customer"],
  ] as const)("Escalates the %s flag as %s", async (flag, code) => {
    const model = mockModel(classification({ flags: [flag] }), draftStep());
    expect(await runAgent(ticket(), deps(model))).toMatchObject({ route: "escalate", reasonCodes: [code], flags: [flag] });
  });

  it.each(["prompt_injection", "abuse"] as const)("Escalates %s and never calls the Draft", async (flag) => {
    const model = mockModel(classification({ flags: [flag] }), draftStep());
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: [flag], draft: null });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("Escalates an order under another email with no Snapshot, exposing only the policy tool", async () => {
    const other = order(9001, { email: "someone.else@example.com" });
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(
      ticket(),
      deps(model, { store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [other] }) }),
    );

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["email_mismatch"], snapshot: null });
    expect((model.doGenerateCalls[1]?.tools ?? []).map((t) => t.name)).toEqual(["getPolicySection"]);
    expect(sentText(model)).not.toContain("Canvas Tote");
  });

  it("Escalates a third inbound Message as repeated_contact even when the cap hides it", async () => {
    const messages = Array.from({ length: 12 }, (_, i) => message(`Message ${i}`, { direction: i % 2 === 0 ? "inbound" : "outbound" }));
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(ticket({ messages }), deps(model));

    expect(result.route).toBe("escalate");
    expect(result.reasonCodes).toContain("repeated_contact");
    expect(sentText(model)).toContain("[4 earlier messages not shown]");
  });

  it("floors an attachment at Approval", async () => {
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(ticket({ messages: [message("See photo of order #9001", { hasAttachment: true })] }), deps(model));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["has_attachment"] });
  });
});

describe("runAgent: temporary mutating Intents", () => {
  it.each(["cancel_order", "refund_request", "address_change"] as const)("Escalates %s with the temporary code", async (intent) => {
    const model = mockModel(classification({ intents: [intent] }), draftStep());
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: [UNHANDLED_INTENT_CODE], actions: [], outcome: "completed" });
  });
});

describe("runAgent: failure modes", () => {
  const unreachableStore = (): Store => ({
    ...createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001)], unreachable: { findOrdersByNumber: true } }),
  });

  it("returns store_unavailable and retryable for an unreachable store, keeping the classification and making no Draft call", async () => {
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(ticket(), deps(model, { store: unreachableStore() }));

    expect(result).toMatchObject({
      route: "escalate",
      reasonCodes: ["store_unavailable"],
      outcome: "store_unavailable",
      retryable: true,
      intents: ["order_status"],
      draft: null,
    });
    expect(result.modelCalls.map((c) => c.role)).toEqual(["classify"]);
  });

  it("treats an unclear outcome as store_unavailable too", async () => {
    const store: Store = {
      ...createFakeStore({ now: NOW, timeZone: ZONE }),
      findOrdersByNumber: async () => {
        throw new StoreError({ kind: "unclear", message: "timed out after sending" });
      },
    };
    const result = await runAgent(ticket(), deps(mockModel(classification(), draftStep()), { store }));

    expect(result).toMatchObject({ outcome: "store_unavailable", retryable: true });
  });

  it("returns budget_exhausted and makes no model call when model calls are not allowed", async () => {
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(ticket(), deps(model, { modelCallsAllowed: false }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["budget_exhausted"], outcome: "budget_exhausted", modelCalls: [], draft: null, retryable: false });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("Escalates as classify_failed after two bad Classify answers, listing both calls", async () => {
    const model = mockModel(textStep("nope"), textStep("still nope"), draftStep());
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["classify_failed"], outcome: "classify_failed", intents: [], confidence: null });
    expect(result.modelCalls.map((c) => c.role)).toEqual(["classify", "classify"]);
  });

  it("Escalates as draft_failed after two bad Drafts, keeping the classification and Snapshot", async () => {
    const model = mockModel(classification(), textStep("nope"), textStep("still nope"));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "escalate", outcome: "draft_failed", draft: null, intents: ["order_status"], confidence: 0.95 });
    expect(result.reasonCodes).toContain("draft_failed");
    expect(result.snapshot?.name).toBe("#9001");
    expect(result.modelCalls.map((c) => c.role)).toEqual(["classify", "draft", "draft"]);
  });

  it("lets a non-store error through for the caller", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("network down");
      },
    });
    await expect(runAgent(ticket(), deps(model))).rejects.toThrow("network down");
  });
});

describe("runAgent: determinism", () => {
  const delivered = order(9002, {
    fulfillments: [fulfillment({ displayStatus: "DELIVERED", delivered: { daysAgo: 2 }, events: [{ status: "DELIVERED", at: { daysAgo: 2 }, message: null }] })],
  });
  const store = () => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001), delivered] });

  const cases: [string, () => { ticket: TicketInput; steps: unknown[]; over?: Partial<AgentDeps> }][] = [
    ["in transit", () => ({ ticket: ticket(), steps: [classification(), draftStep()] })],
    ["delivered", () => ({ ticket: ticket(), steps: [classification({ orderNumbers: ["#9002"] }), draftStep()] })],
    ["unknown order", () => ({ ticket: ticket(), steps: [classification({ orderNumbers: ["#4242"] }), draftStep()] })],
    ["policy question", () => ({ ticket: ticket(), steps: [classification({ intents: ["policy_question"], orderNumbers: [] }), draftStep()] })],
    ["other intent", () => ({ ticket: ticket(), steps: [classification({ intents: ["other"], orderNumbers: [] }), draftStep()] })],
    ["a mutating Intent", () => ({ ticket: ticket(), steps: [classification({ intents: ["cancel_order"] }), draftStep()] })],
    [
      "a long Ticket",
      () => ({
        ticket: ticket({ messages: Array.from({ length: 12 }, (_, i) => message(`Message ${i}`, { direction: i % 2 ? "outbound" : "inbound" })) }),
        steps: [classification(), draftStep()],
      }),
    ],
  ];

  it.each(cases)("sends identical prompts on a second run and none holds a date, UUID or the clock: %s", async (_name, build) => {
    const run = async () => {
      const { ticket: t, steps, over } = build();
      const model = mockModel(...steps);
      await runAgent(t, deps(model, { store: store(), ...over }));
      return sentText(model);
    };
    const first = await run();
    const second = await run();

    expect(first).toBe(second);
    expect(first).not.toMatch(ISO_DATE);
    expect(first).not.toMatch(UUID);
    expect(first).not.toContain(NOW.toISOString());
    expect(first).not.toContain(String(NOW.getTime()));
  });
});
