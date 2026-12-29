import { NoOutputGeneratedError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import type { EmailedOrder, SharedFulfillment, SharedOrder } from "../evals/orders";
import { statesPlannedActionAsDone, type MutatingActionKind } from "../evals/premature-outcome";
import { StoreError } from "../store/errors";
import { createFakeStore } from "../store/fake";
import { parsePolicy } from "../store/policy/loader";
import type { Store } from "../store/snapshot";
import { runAgent, type AgentDeps } from "./run-agent";
import type { Extracted, Intent, ModelFlag } from "./result";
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

const classification = (
  over: {
    intents?: Intent[];
    confidence?: number;
    orderNumbers?: string[];
    flags?: ModelFlag[];
    lineItems?: { title: string; quantity: number | null }[];
    newAddress?: Extracted["newAddress"];
  } = {},
) =>
  textStep({
    intents: over.intents ?? ["order_status"],
    confidence: over.confidence ?? 0.95,
    extracted: { orderNumbers: over.orderNumbers ?? ["#9001"], lineItems: over.lineItems ?? [], newAddress: over.newAddress ?? null },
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

const order = (n: number, over: Partial<EmailedOrder> = {}): EmailedOrder => ({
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
  monotonicMs: () => 0,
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

  /** The fake store, recording the name of every method the Run calls on it. */
  const watchedStore = () => {
    const store = createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001)] });
    const reads: string[] = [];
    const watched = new Proxy(store, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          reads.push(String(key));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    return { watched, reads };
  };

  it("Escalates not_customer as not_a_customer even at confidence 0.99, with only the Classify call and no store read", async () => {
    const model = mockModel(classification({ flags: ["not_customer"], confidence: 0.99 }), draftStep());
    const { watched, reads } = watchedStore();

    const result = await runAgent(ticket(), deps(model, { store: watched }));

    expect(result).toMatchObject({
      route: "escalate",
      reasonCodes: ["not_a_customer"],
      flags: ["not_customer"],
      actions: [],
      draft: null,
      thresholdSides: null,
      retryable: false,
      outcome: "completed",
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(result.modelCalls.map((c) => c.role)).toEqual(["classify"]);
    expect(reads).toEqual([]);
  });

  it.each([
    ["chargeback", "chargeback_threat"],
    ["legal", "legal_threat"],
    ["abuse", "abuse"],
    ["prompt_injection", "prompt_injection"],
  ] as const)("keeps the %s flag's %s next to not_a_customer, with no store read and no Draft call", async (flag, code) => {
    const model = mockModel(classification({ flags: ["not_customer", flag] }), draftStep());
    const { watched, reads } = watchedStore();

    const result = await runAgent(ticket(), deps(model, { store: watched }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["not_a_customer", code], actions: [], draft: null, outcome: "completed" });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(reads).toEqual([]);
  });

  it.each<[string, Partial<TicketInput>]>([
    ["a third inbound Message", { messages: ["One", "Two", "Three"].map((t) => message(t)) }],
    ["another recent open Ticket", { otherOpenTickets: [{ createdAt: new Date("2026-12-12T15:00:00Z") }] }],
  ])("keeps repeated_contact next to not_a_customer for %s, with no store read and no Draft call", async (_case, over) => {
    const model = mockModel(classification({ flags: ["not_customer"] }), draftStep());
    const { watched, reads } = watchedStore();

    const result = await runAgent(ticket(over), deps(model, { store: watched }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["not_a_customer", "repeated_contact"], actions: [], draft: null });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(reads).toEqual([]);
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

describe("runAgent: address_change", () => {
  const unfulfilledOrder = (over: Partial<EmailedOrder> = {}) =>
    order(9001, {
      fulfillmentStatus: "UNFULFILLED",
      fulfillments: [],
      lineItems: [{ id: "gid://shopify/LineItem/9001", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0 }],
      shippingAddress: {
        firstName: "Dana", lastName: "Example", address1: "1 Old Street", address2: "Flat 2", city: "London",
        province: null, provinceCode: null, zip: "N1 1AA", country: "United Kingdom", countryCode: "GB",
      },
      ...over,
    });
  const storeWith = (o: SharedOrder) => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [o] });
  const counter = () => {
    let n = 0;
    return () => `action-${(n += 1)}`;
  };
  const GB = { line1: "12 Elm Road", line2: null, city: "Leeds", provinceCode: null, postcode: "LS1 4AB", countryCode: "GB" };
  const cls = (newAddress: Extracted["newAddress"] = GB) => classification({ intents: ["address_change"], newAddress });
  const changeReply = "Hi Dana, once the team has approved it, the delivery address of your order #9001 will be changed to 12 Elm Road, Leeds.";

  it("builds an update Action and its paired send_reply, ids from newActionId, sharing the Approval Route", async () => {
    const model = mockModel(cls(), draftStep({ reply: changeReply }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], outcome: "completed", intents: ["address_change"] });
    expect(result.actions).toEqual([
      {
        kind: "update_shipping_address",
        actionId: "action-1",
        ticketId: TICKET_ID,
        orderId: "gid://shopify/Order/9001",
        operation: "orderUpdate",
        variables: {
          input: {
            id: "gid://shopify/Order/9001",
            shippingAddress: { address1: "12 Elm Road", address2: null, city: "Leeds", provinceCode: null, zip: "LS1 4AB", countryCode: "GB" },
          },
        },
      },
      { kind: "send_reply", actionId: "action-2", ticketId: TICKET_ID, operation: "send_reply", variables: { text: changeReply } },
    ]);
  });

  it("builds the update for a US address with the state as its code", async () => {
    const o = unfulfilledOrder({ shippingAddress: { ...unfulfilledOrder().shippingAddress!, countryCode: "US", country: "United States" } });
    const us = { line1: "500 Main St", line2: "Apt 4", city: "Springfield", provinceCode: "Illinois", postcode: "62701", countryCode: "US" };
    const result = await runAgent(ticket(), deps(mockModel(cls(us), draftStep({ reply: changeReply })), { store: storeWith(o), newActionId: counter() }));

    expect(result.actions[0]).toMatchObject({
      kind: "update_shipping_address",
      variables: { input: { shippingAddress: { address1: "500 Main St", address2: "Apt 4", provinceCode: "IL", zip: "62701", countryCode: "US" } } },
    });
  });

  it.each([
    [
      "Ontario's code outside the US",
      { province: "Ontario", provinceCode: "ON", country: "Canada", countryCode: "CA" },
      { line1: "200 Bay Street", line2: null, city: "Toronto", provinceCode: "ON", postcode: "M5J 2J2", countryCode: "CA" },
      { provinceCode: "ON", countryCode: "CA" },
    ],
    [
      "D.C.'s code",
      { province: "Illinois", provinceCode: "IL", country: "United States", countryCode: "US" },
      { line1: "1100 K Street NW", line2: null, city: "Washington", provinceCode: "DC", postcode: "20005", countryCode: "US" },
      { provinceCode: "DC", countryCode: "US" },
    ],
    [
      "USA as the country",
      { province: "Illinois", provinceCode: "IL", country: "United States", countryCode: "US" },
      { line1: "500 Main St", line2: null, city: "Springfield", provinceCode: "IL", postcode: "62701", countryCode: "USA" },
      { provinceCode: "IL", countryCode: "US" },
    ],
  ])("builds the update with the province code for %s", async (_name, current, newAddress, to) => {
    const o = unfulfilledOrder({ shippingAddress: { ...unfulfilledOrder().shippingAddress!, ...current } });
    const result = await runAgent(ticket(), deps(mockModel(cls(newAddress), draftStep({ reply: changeReply })), { store: storeWith(o), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"] });
    expect(result.actions[0]).toMatchObject({ kind: "update_shipping_address", variables: { input: { shippingAddress: to } } });
  });

  it("describes the planned address to the Draft in plain words, without the order id or the Action id", async () => {
    const model = mockModel(cls(), draftStep({ reply: changeReply }));
    await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: () => "0192f3a4-5b6c-7d8e-9f01-23456789abce" }));

    const sent = sentText(model);
    expect(sent).toContain("change the delivery address to 12 Elm Road, Leeds, LS1 4AB, GB");
    expect(sent).not.toContain("gid://shopify/Order/9001");
    expect(sent).not.toContain("0192f3a4-5b6c-7d8e-9f01-23456789abce");
  });

  it("does not touch the order's current address: the update waits for approval", async () => {
    const store = storeWith(unfulfilledOrder());
    await runAgent(ticket(), deps(mockModel(cls(), draftStep({ reply: changeReply })), { store, newActionId: counter() }));

    const snap = await store.buildSnapshot("gid://shopify/Order/9001");
    expect(snap.shippingAddress?.address1).toBe("1 Old Street");
  });

  it.each([
    ["no address", null],
    ["a missing postcode", { ...GB, postcode: null }],
    ["a missing country", { ...GB, countryCode: null }],
  ])("asks for the full address as an Auto reply with no Action: %s", async (_name, newAddress) => {
    const model = mockModel(cls(newAddress), draftStep({ reply: "Hi Dana, could you send your full new delivery address, including the country?" }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "auto", reasonCodes: [], actions: [], outcome: "completed" });
    expect(sentText(model)).toContain("full new delivery address");
  });

  it.each([
    { name: "a different country", o: unfulfilledOrder(), address: { ...GB, countryCode: "FR" }, code: "cross_country_address" },
    { name: "a shipped order", o: order(9001), address: GB, code: "address_after_fulfillment" },
    {
      name: "a partly fulfilled order",
      o: unfulfilledOrder({
        fulfillmentStatus: "PARTIALLY_FULFILLED",
        lineItems: [{ id: "gid://shopify/LineItem/9001", title: "Canvas Tote", quantity: 2, fulfilledQuantity: 1 }],
      }),
      address: GB,
      code: "address_after_fulfillment",
    },
    { name: "no shipping address", o: unfulfilledOrder({ shippingAddress: null }), address: GB, code: "no_shipping_address" },
  ])("Escalates as $code with a holding reply and no Action: $name", async ({ o, address, code }) => {
    const model = mockModel(cls(address), draftStep({ reply: "A member of the team will look at this." }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(o), newActionId: counter() }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: [code], actions: [], draft: { reply: "A member of the team will look at this." } });
  });

  it("only tells the customer a cancelled order is cancelled, with no Action", async () => {
    const o = unfulfilledOrder({ cancelled: { daysAgo: 1, time: "07:00" } });
    const result = await runAgent(ticket(), deps(mockModel(cls(), draftStep()), { store: storeWith(o), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["order_cancelled"], actions: [] });
  });

  it("Escalates with no Action when the Draft fails", async () => {
    const model = mockModel(cls(), textStep("nope"), textStep("still nope"));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "escalate", outcome: "draft_failed", actions: [] });
    expect(result.reasonCodes).toContain("draft_failed");
  });

  describe("prompts", () => {
    const cases: [string, unknown[], () => Store][] = [
      ["a planned address change", [cls(), draftStep({ reply: changeReply })], () => storeWith(unfulfilledOrder())],
      ["a request for the full address", [cls(null), draftStep()], () => storeWith(unfulfilledOrder())],
      ["a different country", [cls({ ...GB, countryCode: "FR" }), draftStep()], () => storeWith(unfulfilledOrder())],
      ["an address change after fulfillment", [cls(), draftStep()], () => storeWith(order(9001))],
    ];
    const ACTION_ID = "0192f3a4-5b6c-7d8e-9f01-23456789abce";

    it.each(cases)("are identical on a second run and hold no date, UUID, Ticket id or Action id: %s", async (_name, steps, makeStore) => {
      const run = async () => {
        const model = mockModel(...steps);
        await runAgent(ticket(), deps(model, { store: makeStore(), newActionId: () => ACTION_ID }));
        return model.doGenerateCalls.flatMap((c) => c.prompt);
      };
      const first = await run();
      const second = await run();
      expect(JSON.stringify(first)).toBe(JSON.stringify(second));

      const written = JSON.stringify(first.filter((m) => m.role === "system" || m.role === "user"));
      expect(written).not.toMatch(ISO_DATE);
      expect(written).not.toMatch(UUID);
      expect(written).not.toContain(TICKET_ID);
      expect(written).not.toContain(ACTION_ID);
      expect(written).not.toContain(NOW.toISOString());
    });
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

describe("runAgent: what each model call records", () => {
  it("numbers each call's attempt, and each Draft call's step within its attempt", async () => {
    const model = mockModel(
      textStep("nope"),
      classification(),
      toolStep("getTrackingHistory", {}),
      textStep("not a draft"),
      toolStep("getTrackingHistory", {}),
      draftStep(),
    );
    const result = await runAgent(ticket(), deps(model));

    expect(result.outcome).toBe("completed");
    expect(result.modelCalls.map((c) => [c.role, c.attempt, c.step])).toEqual([
      ["classify", 1, null],
      ["classify", 2, null],
      ["draft", 1, 1],
      ["draft", 1, 2],
      ["draft", 2, 1],
      ["draft", 2, 2],
    ]);
  });

  it("times each call in whole milliseconds on the clock it is given", async () => {
    const readings = [1000, 1120, 2000, 2450.2, 3000, 3005.6];
    const model = mockModel(classification(), toolStep("getTrackingHistory", {}), draftStep());
    const result = await runAgent(ticket(), deps(model, { monotonicMs: () => readings.shift()! }));

    expect(result.modelCalls.map((c) => c.elapsedMs)).toEqual([120, 450, 6]);
  });

  it("returns the Draft's tool calls with what each returned, in call order, an unknown section included", async () => {
    const model = mockModel(
      classification({ intents: ["policy_question"], orderNumbers: [] }),
      toolStep("getPolicySection", { id: "warranty" }),
      toolStep("getPolicySection", { id: "returns" }),
      draftStep({ reply: "Returns are accepted for 30 days.", citedSectionIds: ["returns"] }),
    );
    const result = await runAgent(ticket({ messages: [message("What is your returns policy?")] }), deps(model));

    expect(result.toolResults).toEqual([
      { toolName: "getPolicySection", input: { id: "warranty" }, output: { error: "unknown_section" } },
      { toolName: "getPolicySection", input: { id: "returns" }, output: expect.objectContaining({ id: "returns" }) },
    ]);
    expect(result.toolCalls).toEqual([
      { toolName: "getPolicySection", input: { id: "warranty" } },
      { toolName: "getPolicySection", input: { id: "returns" } },
    ]);
  });

  it("records a Draft call that gave no output and reported no usage, with no usage and no time", async () => {
    let calls = 0;
    const model = new MockLanguageModelV4({
      modelId: "test-model",
      doGenerate: async () => {
        calls += 1;
        if (calls === 1) return classification() as never;
        throw new NoOutputGeneratedError();
      },
    });
    const result = await runAgent(ticket(), deps(model, { monotonicMs: () => 50 * calls }));

    expect(result.outcome).toBe("draft_failed");
    expect(result.modelCalls.map(({ role, attempt, step, usage, elapsedMs }) => ({ role, attempt, step, usage, elapsedMs }))).toEqual([
      { role: "classify", attempt: 1, step: null, usage: expect.objectContaining({ raw: USAGE.raw }), elapsedMs: 50 },
      { role: "draft", attempt: 1, step: 1, usage: undefined, elapsedMs: null },
      { role: "draft", attempt: 2, step: 1, usage: undefined, elapsedMs: null },
    ]);
  });

  it("keeps a usage record for every step of a Draft attempt whose last answer could not be read", async () => {
    const model = mockModel(classification(), toolStep("getTrackingHistory", {}), textStep("not a draft"), textStep("still not"));
    const result = await runAgent(ticket(), deps(model));

    expect(result.outcome).toBe("draft_failed");
    expect(result.modelCalls.filter((c) => c.role === "draft").map((c) => [c.attempt, c.step, c.usage === undefined])).toEqual([
      [1, 1, false],
      [1, 2, false],
      [2, 1, false],
    ]);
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

describe("runAgent: read-only case table", () => {
  const longTicket = Array.from({ length: 11 }, (_, i) => message(`Earlier ${i}`, { direction: "outbound" }));
  const stale = order(9001, { fulfillments: [fulfillment({ events: [{ status: "IN_TRANSIT", at: { daysAgo: 8 }, message: null }] })] });
  const fresh = order(9001, { fulfillments: [fulfillment({ events: [{ status: "IN_TRANSIT", at: { daysAgo: 7 }, message: null }] })] });

  interface Case {
    name: string;
    orders: SharedOrder[];
    cls?: Parameters<typeof classification>[0];
    ticket?: Partial<TicketInput>;
    /** Policy sections the Draft reads and cites, for a case that answers a policy question. */
    cites?: string[];
    expected: { route: string; reasonCodes: string[]; snapshotName: string | null };
  }

  const cases: Case[] = [
    { name: "an unfulfilled order is Auto", orders: [order(9001, { fulfillmentStatus: "UNFULFILLED", fulfillments: [] })], expected: { route: "auto", reasonCodes: [], snapshotName: "#9001" } },
    {
      name: "an attempted delivery goes to Approval as delivery_exception",
      orders: [order(9001, { fulfillments: [fulfillment({ displayStatus: "ATTEMPTED_DELIVERY", events: [{ status: "ATTEMPTED_DELIVERY", at: { daysAgo: 1 }, message: null }] })] })],
      expected: { route: "approval", reasonCodes: ["delivery_exception"], snapshotName: "#9001" },
    },
    { name: "tracking 8 days old goes to Approval as tracking_stale", orders: [stale], expected: { route: "approval", reasonCodes: ["tracking_stale"], snapshotName: "#9001" } },
    { name: "tracking 7 days old is not stale", orders: [fresh], expected: { route: "auto", reasonCodes: [], snapshotName: "#9001" } },
    {
      name: "a cancelled order goes to Approval as order_cancelled",
      orders: [order(9001, { fulfillmentStatus: "UNFULFILLED", fulfillments: [], cancelled: { daysAgo: 4, time: "07:00" }, cancelReason: "CUSTOMER" })],
      expected: { route: "approval", reasonCodes: ["order_cancelled"], snapshotName: "#9001" },
    },
    {
      name: "order_status with policy_question gives one Auto reply",
      orders: [order(9001)],
      cls: { intents: ["order_status", "policy_question"] },
      cites: ["returns"],
      expected: { route: "auto", reasonCodes: [], snapshotName: "#9001" },
    },
    { name: "other beside a real Intent is dropped", orders: [order(9001)], cls: { intents: ["other", "order_status"] }, expected: { route: "auto", reasonCodes: [], snapshotName: "#9001" } },
    {
      name: "a mutating Intent beside another Escalates as mutating_multi_intent",
      orders: [order(9001)],
      cls: { intents: ["cancel_order", "order_status"] },
      expected: { route: "escalate", reasonCodes: ["mutating_multi_intent"], snapshotName: "#9001" },
    },
    {
      name: "two order numbers need approval to ask which one",
      orders: [order(9001), order(9003)],
      cls: { orderNumbers: ["#9001", "#9003"] },
      expected: { route: "approval", reasonCodes: ["ambiguous_order"], snapshotName: null },
    },
    { name: "no number and no orders for the sender asks for the number", orders: [], cls: { orderNumbers: [] }, expected: { route: "auto", reasonCodes: [], snapshotName: null } },
    { name: "no number and one order uses that order", orders: [order(9001)], cls: { orderNumbers: [] }, expected: { route: "auto", reasonCodes: [], snapshotName: "#9001" } },
    {
      name: "no number and several orders answers order_status for the newest",
      orders: [order(9001, { processedDaysAgo: 9 }), order(9003, { processedDaysAgo: 2 })],
      cls: { orderNumbers: [] },
      expected: { route: "auto", reasonCodes: [], snapshotName: "#9003" },
    },
    { name: "an order 60 days old is still found", orders: [order(9001, { processedDaysAgo: 60 })], expected: { route: "auto", reasonCodes: [], snapshotName: "#9001" } },
    { name: "an order 61 days old reads like a missing one", orders: [order(9001, { processedDaysAgo: 61 })], expected: { route: "auto", reasonCodes: [], snapshotName: null } },
    {
      name: "another open Ticket 3 days ago Escalates as repeated_contact",
      orders: [order(9001)],
      ticket: { otherOpenTickets: [{ createdAt: new Date("2026-12-11T15:00:00Z") }] },
      expected: { route: "escalate", reasonCodes: ["repeated_contact"], snapshotName: "#9001" },
    },
    {
      name: "another open Ticket 8 days ago does not",
      orders: [order(9001)],
      ticket: { otherOpenTickets: [{ createdAt: new Date("2026-12-06T15:00:00Z") }] },
      expected: { route: "auto", reasonCodes: [], snapshotName: "#9001" },
    },
    {
      name: "a truncated body floors at Approval as body_truncated",
      orders: [order(9001)],
      ticket: { messages: [message("Where is #9001?", { bodyTruncated: true })] },
      expected: { route: "approval", reasonCodes: ["body_truncated"], snapshotName: "#9001" },
    },
    {
      name: "a capped history floors at Approval as history_truncated",
      orders: [order(9001)],
      ticket: { messages: [...longTicket, message("Where is #9001?")] },
      expected: { route: "approval", reasonCodes: ["history_truncated"], snapshotName: "#9001" },
    },
  ];

  it.each(cases)("$name", async ({ orders, cls, ticket: over, cites = [], expected }) => {
    // A reply about a verified order reads it first, so the Draft checks see a grounded reply.
    const reads = expected.snapshotName === null ? [] : [toolStep("getOrderDetails", {}), toolStep("getTrackingHistory", {})];
    const model = mockModel(classification(cls), ...reads, ...cites.map((id) => toolStep("getPolicySection", { id })), draftStep({ citedSectionIds: cites }));
    const result = await runAgent(ticket(over), deps(model, { store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: orders }) }));

    expect(result.route).toBe(expected.route);
    expect(result.reasonCodes).toEqual(expected.reasonCodes);
    expect(result.snapshot?.name ?? null).toBe(expected.snapshotName);
    expect(result.outcome).toBe("completed");
  });

  it("reports a getOrderDetails call", async () => {
    const model = mockModel(classification(), toolStep("getOrderDetails", {}), draftStep());
    const result = await runAgent(ticket(), deps(model));

    expect(result.toolCalls).toEqual([{ toolName: "getOrderDetails", input: {} }]);
  });
});

describe("runAgent: determinism with tools and Escalates", () => {
  const mismatch = () => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001, { email: "someone.else@example.com" })] });
  const outage = () => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001)], unreachable: { findOrdersByNumber: true } });
  const ambiguous = () => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001), order(9003)] });

  const cases: [string, unknown[], Partial<AgentDeps>, Partial<TicketInput>?][] = [
    ["tool output in the prompt", [classification(), toolStep("getTrackingHistory", {}), toolStep("getOrderDetails", {}), draftStep()], {}],
    ["an email mismatch", [classification(), draftStep()], { store: mismatch() }],
    ["an injection flag", [classification({ flags: ["prompt_injection"] }), draftStep()], {}],
    ["a legal flag", [classification({ flags: ["legal"] }), draftStep()], {}],
    ["an ambiguous order", [classification({ orderNumbers: ["#9001", "#9003"] }), draftStep()], { store: ambiguous() }],
    ["a store outage", [classification(), draftStep()], { store: outage() }],
    ["a Draft retry", [classification(), textStep("nope"), draftStep()], {}],
  ];

  it.each(cases)("is byte-identical on a second run and the prompts it writes hold no date, UUID or the clock: %s", async (_name, steps, over, t) => {
    const run = async () => {
      const model = mockModel(...steps);
      await runAgent(ticket(t), deps(model, { ...over }));
      return model.doGenerateCalls.flatMap((c) => c.prompt);
    };
    const first = await run();
    const second = await run();
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));

    // Tool results are the store's own data and may hold dates; the text this module writes may not.
    const written = JSON.stringify(first.filter((m) => m.role === "system" || m.role === "user"));
    expect(written).not.toMatch(ISO_DATE);
    expect(written).not.toMatch(UUID);
    expect(written).not.toContain(NOW.toISOString());
  });
});

describe("runAgent: Draft checks tighten a Run", () => {
  const POLICY_WITH_REFUNDS = parsePolicy(
    [
      "# Policy",
      "",
      "## Returns {#returns}",
      "You can send an item back if it is unused. The time window is in the Refunds section.",
      "",
      "## Refunds {#refunds}",
      "You can request a refund within 30 days of the day your order was delivered.",
    ].join("\n"),
  );

  it("Escalates a policy question whose reply cites no section it fetched, as no_policy_match", async () => {
    const model = mockModel(
      classification({ intents: ["policy_question"], orderNumbers: [] }),
      draftStep({ reply: "Returns are accepted for 30 days.", citedSectionIds: ["returns"] }),
    );
    const result = await runAgent(ticket({ messages: [message("What is your returns policy?")] }), deps(model));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["no_policy_match"], outcome: "completed" });
  });

  it("drops a 30-day returns question to Approval when the reply says the policy does not specify it", async () => {
    const model = mockModel(
      classification({ intents: ["policy_question"], orderNumbers: [] }),
      toolStep("getPolicySection", { id: "returns" }),
      draftStep({
        reply: "Thanks for asking. Unfortunately the policy doesn't specify a 30-day deadline for returns.",
        citedSectionIds: ["returns"],
      }),
    );
    const result = await runAgent(
      ticket({ messages: [message("What's your return policy? Can I return something after 30 days?")] }),
      deps(model, { policy: POLICY_WITH_REFUNDS }),
    );

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["no_policy_match"] });
  });

  it("keeps a policy answer that cites the refund window Auto, even though it mentions refunds", async () => {
    const model = mockModel(
      classification({ intents: ["policy_question"], orderNumbers: [] }),
      toolStep("getPolicySection", { id: "returns" }),
      toolStep("getPolicySection", { id: "refunds" }),
      draftStep({
        reply: "You can request a refund within 30 days of the day your order was delivered.",
        citedSectionIds: ["returns", "refunds"],
      }),
    );
    const result = await runAgent(ticket({ messages: [message("Can I return something after 30 days?")] }), deps(model, { policy: POLICY_WITH_REFUNDS }));

    expect(result).toMatchObject({ route: "auto", reasonCodes: [] });
  });

  it("drops an order_status reply that never read the tracking to Approval as ungrounded_reply", async () => {
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["ungrounded_reply"] });
  });

  it("accepts the order details for an unfulfilled order but not the tracking", async () => {
    const unfulfilled = () =>
      createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001, { fulfillmentStatus: "UNFULFILLED", fulfillments: [] })] });

    const details = await runAgent(
      ticket(),
      deps(mockModel(classification(), toolStep("getOrderDetails", {}), draftStep({ reply: "Hi Dana, it is packed soon." })), { store: unfulfilled() }),
    );
    expect(details).toMatchObject({ route: "auto", reasonCodes: [] });

    const tracking = await runAgent(
      ticket(),
      deps(mockModel(classification(), toolStep("getTrackingHistory", {}), draftStep({ reply: "Hi Dana, it is packed soon." })), { store: unfulfilled() }),
    );
    expect(tracking).toMatchObject({ route: "approval", reasonCodes: ["ungrounded_reply"] });
  });

  it("drops an Auto reply that promises a refund nobody proposed to Approval as unbacked_commitment", async () => {
    const model = mockModel(classification(), toolStep("getTrackingHistory", {}), draftStep({ reply: "Hi Dana, it is on its way, and we will refund you for the delay." }));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["unbacked_commitment"] });
  });

  it("drops an Auto reply that states an amount no tool returned", async () => {
    const model = mockModel(classification(), toolStep("getOrderDetails", {}), toolStep("getTrackingHistory", {}), draftStep({ reply: "Hi Dana, your $99.00 order is on its way." }));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["unbacked_commitment"] });
  });

  it("lets a reply state the order total the order details returned", async () => {
    const model = mockModel(classification(), toolStep("getOrderDetails", {}), toolStep("getTrackingHistory", {}), draftStep({ reply: "Hi Dana, your $24.00 order is on its way." }));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "auto", reasonCodes: [] });
  });

  it("does not run the checks on an Escalate: the Route and codes stay as routed", async () => {
    const model = mockModel(classification({ flags: ["legal"] }), draftStep({ reply: "We will refund you." }));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["legal_threat"] });
  });
});

describe("runAgent: cancel_order", () => {
  const unfulfilledOrder = (over: Partial<EmailedOrder> = {}) =>
    order(9001, {
      fulfillmentStatus: "UNFULFILLED",
      fulfillments: [],
      lineItems: [{ id: "gid://shopify/LineItem/9001", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0 }],
      ...over,
    });
  const storeWith = (o: SharedOrder) => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [o] });
  const counter = () => {
    let n = 0;
    return () => `action-${(n += 1)}`;
  };
  const cancelCls = classification({ intents: ["cancel_order"] });
  const cancelReply = "Hi Dana, your order #9001 will be cancelled once the team has approved it.";

  it("builds a cancel Action and its paired send_reply, ids from newActionId, sharing the Approval Route", async () => {
    const model = mockModel(cancelCls, draftStep({ reply: cancelReply }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], outcome: "completed", intents: ["cancel_order"] });
    expect(result.actions).toEqual([
      {
        kind: "cancel_order",
        actionId: "action-1",
        ticketId: TICKET_ID,
        orderId: "gid://shopify/Order/9001",
        operation: "orderCancel",
        variables: {
          orderId: "gid://shopify/Order/9001",
          reason: "CUSTOMER",
          restock: true,
          notifyCustomer: false,
          staffNote: TICKET_ID,
          refundMethod: { originalPaymentMethodsRefund: true },
        },
      },
      { kind: "send_reply", actionId: "action-2", ticketId: TICKET_ID, operation: "send_reply", variables: { text: cancelReply } },
    ]);
    expect(result.snapshot?.name).toBe("#9001");
  });

  it("describes the planned cancel to the Draft in plain words, without the order id or the Action id", async () => {
    const model = mockModel(cancelCls, draftStep({ reply: cancelReply }));
    await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: () => "0192f3a4-5b6c-7d8e-9f01-23456789abce" }));

    const sent = sentText(model);
    expect(sent).toContain("cancel the order");
    expect(sent).not.toContain("gid://shopify/Order/9001");
    expect(sent).not.toContain("0192f3a4-5b6c-7d8e-9f01-23456789abce");
  });

  it("Escalates with no Action when the Draft fails", async () => {
    const model = mockModel(cancelCls, textStep("nope"), textStep("still nope"));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "escalate", outcome: "draft_failed", actions: [] });
    expect(result.reasonCodes).toContain("draft_failed");
  });

  it.each([
    { name: "payment pending", over: { financialStatus: "PENDING" } },
    { name: "payment authorized", over: { financialStatus: "AUTHORIZED" } },
    { name: "a return requested", over: { returnStatus: "RETURN_REQUESTED" } },
    { name: "a return in progress", over: { returnStatus: "IN_PROGRESS" } },
  ])("Escalates a blocked cancel as cancel_blocked with a holding reply and no Action: $name", async ({ over }) => {
    const model = mockModel(cancelCls, draftStep({ reply: "A member of the team will look at this." }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder(over)), newActionId: counter() }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["cancel_blocked"], actions: [], draft: { reply: "A member of the team will look at this." } });
  });

  it.each([
    { name: "a shipped order", o: order(9001) },
    {
      name: "a partly fulfilled order",
      o: order(9001, {
        fulfillmentStatus: "PARTIALLY_FULFILLED",
        lineItems: [{ id: "gid://shopify/LineItem/9001", title: "Canvas Tote", quantity: 2, fulfilledQuantity: 1 }],
      }),
    },
  ])("answers a cancel after fulfillment with a reply-only Approval and policy_decline: $name", async ({ o }) => {
    const model = mockModel(
      cancelCls,
      toolStep("getPolicySection", { id: "returns" }),
      draftStep({ reply: "Hi Dana, your order has shipped, so it can no longer be cancelled.", citedSectionIds: ["returns"] }),
    );
    const result = await runAgent(ticket(), deps(model, { store: storeWith(o), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["policy_decline"], actions: [], outcome: "completed" });
    expect(result.draft?.reply).toContain("can no longer be cancelled");
  });

  const cancelled = () => unfulfilledOrder({ cancelled: { daysAgo: 4, time: "07:00" }, cancelReason: "CUSTOMER" });

  it("confirms an already cancelled order as Auto, with no Action", async () => {
    const model = mockModel(cancelCls, toolStep("getOrderDetails", {}), draftStep({ reply: "Hi Dana, your order #9001 has already been cancelled." }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(cancelled()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "auto", reasonCodes: [], actions: [], outcome: "completed" });
  });

  it("drops an already-cancelled confirmation that promises a new cancel or a refund to Approval", async () => {
    const model = mockModel(cancelCls, draftStep({ reply: "Hi Dana, we will refund you for the cancelled order." }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(cancelled()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["unbacked_commitment"], actions: [] });
  });

  it("builds no Action when the order cannot be found, asking for the order number", async () => {
    const model = mockModel(classification({ intents: ["cancel_order"], orderNumbers: ["#4242"] }), draftStep({ reply: "Hi, what is your order number?" }));
    const result = await runAgent(ticket(), deps(model, { newActionId: counter() }));

    expect(result).toMatchObject({ route: "auto", reasonCodes: [], actions: [], snapshot: null });
  });

  it("builds no Action for an order under another email", async () => {
    const model = mockModel(cancelCls, draftStep({ reply: "A member of the team will look at this." }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder({ email: "someone.else@example.com" })), newActionId: counter() }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["email_mismatch"], actions: [], snapshot: null });
  });

  it("builds no Action when cancel comes with another real Intent", async () => {
    const model = mockModel(classification({ intents: ["cancel_order", "order_status"] }), draftStep());
    const result = await runAgent(ticket(), deps(model, { store: storeWith(unfulfilledOrder()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["mutating_multi_intent"], actions: [] });
  });

  it("keeps the cancel Action and adds the floor code when a Message has an attachment", async () => {
    const model = mockModel(cancelCls, draftStep({ reply: cancelReply }));
    const result = await runAgent(
      ticket({ messages: [message("Please cancel #9001", { hasAttachment: true })] }),
      deps(model, { store: storeWith(unfulfilledOrder()), newActionId: counter() }),
    );

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action", "has_attachment"] });
    expect(result.actions.map((a) => a.kind)).toEqual(["cancel_order", "send_reply"]);
  });

  describe("prompts", () => {
    const cases: [string, unknown[], () => Store][] = [
      ["a planned cancel", [cancelCls, draftStep({ reply: cancelReply })], () => storeWith(unfulfilledOrder())],
      ["a blocked cancel", [cancelCls, draftStep()], () => storeWith(unfulfilledOrder({ financialStatus: "PENDING" }))],
      ["a cancel after fulfillment", [cancelCls, draftStep()], () => storeWith(order(9001))],
      ["an already cancelled order", [cancelCls, draftStep()], () => storeWith(cancelled())],
    ];
    const ACTION_ID = "0192f3a4-5b6c-7d8e-9f01-23456789abce";

    it.each(cases)("are identical on a second run and hold no date, UUID, Ticket id or Action id: %s", async (_name, steps, makeStore) => {
      const run = async () => {
        const model = mockModel(...steps);
        await runAgent(ticket(), deps(model, { store: makeStore(), newActionId: () => ACTION_ID }));
        return model.doGenerateCalls.flatMap((c) => c.prompt);
      };
      const first = await run();
      const second = await run();
      expect(JSON.stringify(first)).toBe(JSON.stringify(second));

      const written = JSON.stringify(first.filter((m) => m.role === "system" || m.role === "user"));
      expect(written).not.toMatch(ISO_DATE);
      expect(written).not.toMatch(UUID);
      expect(written).not.toContain(TICKET_ID);
      expect(written).not.toContain(ACTION_ID);
      expect(written).not.toContain(NOW.toISOString());
    });
  });
});

describe("runAgent: refund_request", () => {
  const ORDER = "gid://shopify/Order/9001";
  const LINE = "gid://shopify/LineItem/9001";
  const delivered = (daysAgo: number) =>
    fulfillment({ displayStatus: "DELIVERED", delivered: { daysAgo }, events: [{ status: "DELIVERED", at: { daysAgo }, message: "Delivered" }] });
  const deliveredOrder = (over: Partial<EmailedOrder> = {}, daysAgo = 5) => order(9001, { fulfillments: [delivered(daysAgo)], ...over });
  const unfulfilledOrder = (over: Partial<EmailedOrder> = {}) =>
    order(9001, { fulfillmentStatus: "UNFULFILLED", fulfillments: [], lineItems: [{ id: LINE, title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0 }], ...over });
  const storeWith = (o: SharedOrder, unreachable: Parameters<typeof createFakeStore>[0]["unreachable"] = {}) =>
    createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [o], unreachable });
  const counter = () => {
    let n = 0;
    return () => `action-${(n += 1)}`;
  };
  const refundCls = (lineItems: { title: string; quantity: number | null }[] = []) => classification({ intents: ["refund_request"], lineItems });
  const refundReply = "Hi Dana, your refund will be made once the team has approved it.";
  const twoLines: SharedOrder["lineItems"] = [
    { id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, unitPrice: "24.0" },
    { id: "gid://shopify/LineItem/2", title: "Ceramic Mug", quantity: 3, fulfilledQuantity: 3, unitPrice: "10.0" },
  ];

  const refundPayload = (id: string, lines: { lineItemId: string; quantity: number }[], amount: string, parent = "9001") => ({
    kind: "refund_order",
    actionId: id,
    ticketId: TICKET_ID,
    orderId: ORDER,
    operation: "refundCreate",
    variables: {
      input: {
        orderId: ORDER,
        notify: false,
        note: `ticket ${TICKET_ID} action ${id}`,
        refundLineItems: lines.map((l) => ({ ...l, restockType: "NO_RESTOCK" })),
        transactions: [{ orderId: ORDER, parentId: `gid://shopify/OrderTransaction/${parent}`, kind: "REFUND", gateway: "manual", amount }],
      },
      key: id,
    },
  });

  it("builds a refund Action from Shopify's preview and its paired send_reply, sharing the Approval Route", async () => {
    const model = mockModel(refundCls(), draftStep({ reply: refundReply }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(deliveredOrder()), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], outcome: "completed", retryable: false });
    expect(result.actions).toEqual([
      refundPayload("action-1", [{ lineItemId: LINE, quantity: 1 }], "24.0"),
      { kind: "send_reply", actionId: "action-2", ticketId: TICKET_ID, operation: "send_reply", variables: { text: refundReply } },
    ]);
  });

  it("refunds only the named items, at the amounts Shopify previews", async () => {
    const model = mockModel(refundCls([{ title: "ceramic mug", quantity: 2 }]), draftStep({ reply: refundReply }));
    const store = storeWith(deliveredOrder({ lineItems: twoLines, total: "54.0" }));
    const result = await runAgent(ticket(), deps(model, { store, newActionId: counter() }));

    expect(result.actions[0]).toEqual(refundPayload("action-1", [{ lineItemId: "gid://shopify/LineItem/2", quantity: 2 }], "20.0"));
  });

  it("builds the cancel-with-refund Action for an unfulfilled order, with no preview", async () => {
    const model = mockModel(refundCls(), draftStep({ reply: "Hi Dana, your order will be cancelled and refunded once the team has approved it." }));
    const store = storeWith(unfulfilledOrder(), { previewRefund: true });
    const result = await runAgent(ticket(), deps(model, { store, newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], outcome: "completed" });
    expect(result.actions.map((a) => a.kind)).toEqual(["cancel_order", "send_reply"]);
    expect(result.actions[0]).toMatchObject({
      operation: "orderCancel",
      variables: { orderId: ORDER, refundMethod: { originalPaymentMethodsRefund: true } },
    });
  });

  it("gives policy_decline and no Action when Shopify's preview totals zero", async () => {
    const free = deliveredOrder({ lineItems: [{ id: LINE, title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, unitPrice: "0.0" }] });
    const model = mockModel(refundCls(), toolStep("getPolicySection", { id: "returns" }), draftStep({ reply: "Hi Dana, there is nothing left to refund.", citedSectionIds: ["returns"] }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(free), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["policy_decline"], actions: [], outcome: "completed" });
    expect(sentText(model)).toContain("already been refunded");
  });

  it("keeps the floors beside the policy_decline from a zero preview", async () => {
    const free = deliveredOrder({ lineItems: [{ id: LINE, title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, unitPrice: "0.0" }] });
    const model = mockModel(refundCls(), draftStep());
    const result = await runAgent(
      ticket({ messages: [message("Refund #9001", { hasAttachment: true })] }),
      deps(model, { store: storeWith(free), newActionId: counter() }),
    );

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["policy_decline", "has_attachment"], actions: [] });
  });

  it("returns store_unavailable and retryable when the preview cannot reach the store, making no Draft call and no Action", async () => {
    const model = mockModel(refundCls(), draftStep());
    const result = await runAgent(ticket(), deps(model, { store: storeWith(deliveredOrder(), { previewRefund: true }), newActionId: counter() }));

    expect(result).toMatchObject({
      route: "escalate",
      reasonCodes: ["store_unavailable"],
      outcome: "store_unavailable",
      retryable: true,
      actions: [],
      draft: null,
      intents: ["refund_request"],
    });
    expect(result.snapshot?.name).toBe("#9001");
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("throws an error that is not a store outage", async () => {
    const store = { ...storeWith(deliveredOrder()), previewRefund: async () => Promise.reject(new StoreError({ kind: "auth", message: "bad token" })) };
    await expect(runAgent(ticket(), deps(mockModel(refundCls(), draftStep()), { store }))).rejects.toThrow("store error: auth");
  });

  it.each([
    { name: "outside the window", o: deliveredOrder({}, 31), words: "outside the refund window" },
    { name: "not yet delivered", o: order(9001), words: "has not been delivered" },
    { name: "already fully refunded", o: deliveredOrder({ financialStatus: "REFUNDED", totalRefunded: "24.0" }), words: "already been refunded" },
  ])("answers a refund $name with a reply-only Approval and policy_decline", async ({ o, words }) => {
    const model = mockModel(refundCls(), toolStep("getPolicySection", { id: "returns" }), draftStep({ reply: "Hi Dana, we cannot refund this order.", citedSectionIds: ["returns"] }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(o), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["policy_decline"], actions: [], outcome: "completed" });
    expect(sentText(model)).toContain(words);
  });

  it("asks which item when a mentioned item matches no line, with no Action", async () => {
    const model = mockModel(refundCls([{ title: "Wool Hat", quantity: null }]), draftStep({ reply: "Hi Dana, which item do you mean?" }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(deliveredOrder({ lineItems: twoLines, total: "54.0" })), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["unmatched_item"], actions: [] });
  });

  it("says a cancelled order's refund will be looked at by the team, with no Action", async () => {
    const cancelled = unfulfilledOrder({ cancelled: { daysAgo: 4, time: "07:00" }, cancelReason: "CUSTOMER" });
    const model = mockModel(refundCls(), draftStep({ reply: "Hi Dana, your order was cancelled and the team will confirm the refund." }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(cancelled), newActionId: counter() }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["order_cancelled"], actions: [] });
  });

  it.each([
    {
      name: "an unfulfilled order where only some items were named",
      o: unfulfilledOrder({ lineItems: twoLines.map((l) => ({ ...l, fulfilledQuantity: 0 })), total: "54.0" }),
      items: [{ title: "Canvas Tote", quantity: null }],
    },
    {
      name: "a partly fulfilled order",
      o: deliveredOrder({ fulfillmentStatus: "PARTIALLY_FULFILLED", lineItems: [{ id: LINE, title: "Canvas Tote", quantity: 2, fulfilledQuantity: 1 }], total: "48.0" }),
      items: [],
    },
    {
      name: "a delivered fulfillment with no delivery date",
      o: deliveredOrder({ fulfillments: [fulfillment({ displayStatus: "DELIVERED", delivered: null, events: [] })] }),
      items: [],
    },
  ])("Escalates as refund_needs_review with a holding reply and no Action: $name", async ({ o, items }) => {
    const model = mockModel(refundCls(items), draftStep({ reply: "A member of the team will look at this." }));
    const result = await runAgent(ticket(), deps(model, { store: storeWith(o), newActionId: counter() }));

    expect(result).toMatchObject({ route: "escalate", reasonCodes: ["refund_needs_review"], actions: [], draft: { reply: "A member of the team will look at this." } });
  });

  it("keeps the refund Action and adds the floor code when a Message has an attachment", async () => {
    const model = mockModel(refundCls(), draftStep({ reply: refundReply }));
    const result = await runAgent(
      ticket({ messages: [message("Refund #9001", { hasAttachment: true })] }),
      deps(model, { store: storeWith(deliveredOrder()), newActionId: counter() }),
    );

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action", "has_attachment"] });
    expect(result.actions.map((a) => a.kind)).toEqual(["refund_order", "send_reply"]);
  });

  it("describes the planned refund to the Draft in plain words: the items and the amount, no ids", async () => {
    const model = mockModel(refundCls([{ title: "Ceramic Mug", quantity: 2 }]), draftStep({ reply: refundReply }));
    const store = storeWith(deliveredOrder({ lineItems: twoLines, total: "54.0" }));
    await runAgent(ticket(), deps(model, { store, newActionId: () => "0192f3a4-5b6c-7d8e-9f01-23456789abce" }));

    const sent = sentText(model);
    expect(sent).toContain("2 x Ceramic Mug");
    expect(sent).toContain("20.00 USD");
    expect(sent).not.toContain("gid://shopify");
    expect(sent).not.toContain("0192f3a4-5b6c-7d8e-9f01-23456789abce");
  });

  describe("prompts", () => {
    const ACTION_ID = "0192f3a4-5b6c-7d8e-9f01-23456789abce";
    const cases: [string, unknown[], () => Store][] = [
      ["a planned refund", [refundCls(), draftStep({ reply: refundReply })], () => storeWith(deliveredOrder())],
      ["a planned refund of named items", [refundCls([{ title: "Ceramic Mug", quantity: 2 }]), draftStep()], () => storeWith(deliveredOrder({ lineItems: twoLines, total: "54.0" }))],
      ["a cancel with a refund", [refundCls(), draftStep()], () => storeWith(unfulfilledOrder())],
      ["a refund outside the window", [refundCls(), draftStep()], () => storeWith(deliveredOrder({}, 31))],
      ["a refund before delivery", [refundCls(), draftStep()], () => storeWith(order(9001))],
      ["an already refunded order", [refundCls(), draftStep()], () => storeWith(deliveredOrder({ financialStatus: "REFUNDED", totalRefunded: "24.0" }))],
      [
        "a preview with nothing to refund",
        [refundCls(), draftStep()],
        () => storeWith(deliveredOrder({ lineItems: [{ id: LINE, title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, unitPrice: "0.0" }] })),
      ],
      ["an item that matches no line", [refundCls([{ title: "Wool Hat", quantity: null }]), draftStep()], () => storeWith(deliveredOrder({ lineItems: twoLines, total: "54.0" }))],
      ["a refund that needs review", [refundCls(), draftStep()], () => storeWith(deliveredOrder({ fulfillments: [fulfillment({ displayStatus: "DELIVERED", delivered: null, events: [] })] }))],
    ];

    it.each(cases)("are identical on a second run and hold no date, UUID, Ticket id, Action id or now: %s", async (_name, steps, makeStore) => {
      const run = async () => {
        const model = mockModel(...steps);
        await runAgent(ticket(), deps(model, { store: makeStore(), newActionId: () => ACTION_ID }));
        return model.doGenerateCalls.flatMap((c) => c.prompt);
      };
      const first = await run();
      const second = await run();
      expect(JSON.stringify(first)).toBe(JSON.stringify(second));

      const written = JSON.stringify(first.filter((m) => m.role === "system" || m.role === "user"));
      expect(written).not.toMatch(ISO_DATE);
      expect(written).not.toMatch(UUID);
      expect(written).not.toContain(TICKET_ID);
      expect(written).not.toContain(ACTION_ID);
      expect(written).not.toContain(NOW.toISOString());
    });
  });
});

describe("runAgent: the Route on each side of the confidence threshold", () => {
  it("works out what the Draft checks would find for a Run lifted by low confidence, without acting on it", async () => {
    const model = mockModel(
      classification({ intents: ["policy_question"], orderNumbers: [], confidence: 0.4 }),
      draftStep({ reply: "Returns are accepted for 30 days.", citedSectionIds: ["returns"] }),
    );
    const result = await runAgent(ticket({ messages: [message("What is your returns policy?")] }), deps(model));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["low_confidence"] });
    expect(result.thresholdSides).toEqual({
      confident: { route: "escalate", reasonCodes: ["no_policy_match"] },
      unsure: { route: "approval", reasonCodes: ["low_confidence"] },
    });
  });

  it("keeps the checked Route of a confident Run and gives low_confidence for the other side", async () => {
    const model = mockModel(classification(), draftStep());
    const result = await runAgent(ticket(), deps(model));

    expect(result.thresholdSides).toEqual({
      confident: { route: "approval", reasonCodes: ["ungrounded_reply"] },
      unsure: { route: "approval", reasonCodes: ["low_confidence"] },
    });
  });

  it("gives no sides when the Run is Approval for another reason, since no threshold moves it", async () => {
    const delivered = order(9001, {
      fulfillments: [fulfillment({ displayStatus: "DELIVERED", delivered: { daysAgo: 2 }, events: [{ status: "DELIVERED", at: { daysAgo: 2 }, message: null }] })],
    });
    const model = mockModel(classification({ confidence: 0.3 }), draftStep());
    const result = await runAgent(ticket(), deps(model, { store: createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [delivered] }) }));

    expect(result).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"], thresholdSides: null });
  });

  it("gives no sides when Classify fails", async () => {
    const model = mockModel(textStep("not json"), textStep("not json"));
    const result = await runAgent(ticket(), deps(model));

    expect(result).toMatchObject({ route: "escalate", thresholdSides: null });
  });
});

describe("runAgent: a planned Action is described to the Draft as pending approval", () => {
  const LINE = "gid://shopify/LineItem/9001";
  const unfulfilled = order(9001, {
    fulfillmentStatus: "UNFULFILLED",
    fulfillments: [],
    lineItems: [{ id: LINE, title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0 }],
    shippingAddress: {
      firstName: "Dana", lastName: "Example", address1: "1 Old Street", address2: null, city: "London",
      province: null, provinceCode: null, zip: "N1 1AA", country: "United Kingdom", countryCode: "GB",
    },
  });
  const delivered = order(9001, {
    fulfillments: [fulfillment({ displayStatus: "DELIVERED", delivered: { daysAgo: 5 }, events: [{ status: "DELIVERED", at: { daysAgo: 5 }, message: "Delivered" }] })],
  });
  const GB = { line1: "12 Elm Road", line2: null, city: "Leeds", provinceCode: null, postcode: "LS1 4AB", countryCode: "GB" };
  const store = (o: SharedOrder) => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [o] });

  const cases: { name: string; cls: unknown; order: SharedOrder; planned: MutatingActionKind }[] = [
    { name: "a cancel", cls: classification({ intents: ["cancel_order"] }), order: unfulfilled, planned: "cancel_order" },
    { name: "a refund", cls: classification({ intents: ["refund_request"] }), order: delivered, planned: "refund_order" },
    { name: "an address change", cls: classification({ intents: ["address_change"], newAddress: GB }), order: unfulfilled, planned: "update_shipping_address" },
  ];

  /** The system and user text of the Draft call, as the model reads it. */
  const draftInstructions = (model: MockLanguageModelV4): string =>
    model.doGenerateCalls
      .at(-1)!
      .prompt.filter((m) => m.role === "system" || m.role === "user")
      .map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n")))
      .join("\n");

  it.each(cases)("never words $name as done or under way, and says it waits for approval", async ({ cls, order: o, planned }) => {
    const model = mockModel(cls, draftStep());
    const result = await runAgent(ticket(), deps(model, { store: store(o) }));
    expect(result.actions.map((a) => a.kind)).toEqual([planned, "send_reply"]);

    const sent = draftInstructions(model);
    expect(statesPlannedActionAsDone(sent, [planned])).toBe(false);
    expect(sent).toMatch(/pending approval/i);
  });
});
