import { describe, expect, it } from "vitest";
import type { Snapshot, SnapshotFulfillment } from "../store/snapshot";
import { policyConfig } from "../store/policy";
import { agentConfig } from "./config";
import type { Extracted, Intent, ModelFlag } from "./result";
import { route, type RouteInput } from "./route";
import type { VerifyOutcome } from "./verify";

const ZONE = "America/New_York";
// 15:00Z is 10:00 in New York, so every "N days ago" below lands on the store day `N` before 14 December.
const NOW = new Date("2026-12-14T15:00:00Z");

/** An instant `days` store-calendar days before NOW, at noon store time. */
const daysAgo = (days: number) =>
  Temporal.Instant.fromEpochMilliseconds(NOW.getTime()).toZonedDateTimeISO(ZONE).with({ hour: 12, minute: 0, second: 0 }).subtract({ days }).toInstant().toString();

const fulfillment = (over: Partial<SnapshotFulfillment> = {}): SnapshotFulfillment => ({
  id: "gid://shopify/Fulfillment/1",
  createdAt: daysAgo(3),
  status: "SUCCESS",
  displayStatus: "IN_TRANSIT",
  carrier: "Parcelway",
  trackingNumber: "PW1",
  trackingUrl: null,
  estimatedDeliveryAt: null,
  deliveredAt: null,
  events: [{ status: "IN_TRANSIT", happenedAt: daysAgo(1), message: null }],
  ...over,
});

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  schemaVersion: 1,
  orderId: "gid://shopify/Order/1",
  name: "#1001",
  email: "dana.example@example.com",
  customerFirstName: "Dana",
  processedAt: daysAgo(4),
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
  fulfillments: [fulfillment()],
  ...over,
});

const verified = (snap: Snapshot = snapshot()): VerifyOutcome => ({ kind: "verified", snapshot: snap, refundWindowDays: 30 });

const inputFor = (over: {
  intents?: Intent[];
  confidence?: number;
  flags?: ModelFlag[];
  verify?: VerifyOutcome;
  inboundCount?: number;
  hasAttachment?: boolean;
  bodyTruncated?: boolean;
  historyTruncated?: boolean;
  otherOpenTickets?: Date[];
  mentionedItems?: { title: string; quantity: number | null }[];
  newAddress?: Extracted["newAddress"];
} = {}) => {
  const input: RouteInput = {
    classification: { intents: over.intents ?? ["order_status"], confidence: over.confidence ?? 0.95, flags: over.flags ?? [] },
    facts: {
      inboundCount: over.inboundCount ?? 1,
      hasAttachment: over.hasAttachment ?? false,
      bodyTruncated: over.bodyTruncated ?? false,
      historyTruncated: over.historyTruncated ?? false,
    },
    mentionedItems: over.mentionedItems ?? [],
    newAddress: over.newAddress ?? null,
    otherOpenTickets: (over.otherOpenTickets ?? []).map((createdAt) => ({ createdAt })),
    verify: over.verify ?? verified(),
    now: NOW,
    timeZone: ZONE,
    config: agentConfig,
    policyConfig,
  };
  return input;
};
const routeFor = (over: Parameters<typeof inputFor>[0] = {}) => route(inputFor(over));

const GB_ADDRESS = { line1: "12 Elm Road", line2: null, city: "Leeds", provinceCode: null, postcode: "LS1 4AB", countryCode: "GB" };
const US_ADDRESS = { line1: "500 Main St", line2: "Apt 4", city: "Springfield", provinceCode: "IL", postcode: "62701", countryCode: "US" };
const unfulfilledOrder = (over: Partial<Snapshot> = {}) =>
  snapshot({
    fulfillmentStatus: "UNFULFILLED",
    fulfillments: [],
    lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 1 }],
    shippingAddress: { firstName: "Dana", lastName: "Example", address1: "1 Old Street", address2: null, city: "London", province: null, provinceCode: null, zip: "N1 1AA", country: "United Kingdom", countryCode: "GB" },
    ...over,
  });

describe("route: order_status on a verified order", () => {
  it.each([
    {
      name: "unfulfilled order with no fulfillments",
      snap: snapshot({ fulfillmentStatus: "UNFULFILLED", fulfillments: [] }),
    },
    { name: "in transit", snap: snapshot() },
    {
      name: "out for delivery",
      snap: snapshot({
        fulfillments: [fulfillment({ displayStatus: "OUT_FOR_DELIVERY", events: [{ status: "OUT_FOR_DELIVERY", happenedAt: daysAgo(0), message: null }] })],
      }),
    },
  ])("is Auto with no codes: $name", ({ snap }) => {
    const out = routeFor({ verify: verified(snap) });
    expect(out.route).toBe("auto");
    expect(out.reasonCodes).toEqual([]);
    expect(out.actions).toEqual([]);
  });
});

const delivered = () =>
  fulfillment({
    displayStatus: "DELIVERED",
    deliveredAt: daysAgo(1),
    events: [{ status: "DELIVERED", happenedAt: daysAgo(1), message: null }],
  });
const latestEvent = (status: string, happenedAt = daysAgo(1)) => fulfillment({ displayStatus: status, events: [{ status, happenedAt, message: null }] });

describe("route: order_status needing a person's eye", () => {
  it("is Approval with delivered_status when delivered", () => {
    const out = routeFor({ verify: verified(snapshot({ fulfillments: [delivered()] })) });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"] });
  });

  it.each(["FAILURE", "ATTEMPTED_DELIVERY", "DELAYED", "READY_FOR_PICKUP"])(
    "is Approval with delivery_exception when the latest event is %s",
    (status) => {
      const out = routeFor({ verify: verified(snapshot({ fulfillments: [latestEvent(status)] })) });
      expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivery_exception"] });
    },
  );

  it.each(["LABEL_PURCHASED", "LABEL_PRINTED", "CONFIRMED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "CARRIER_PICKED_UP"])(
    "treats latest event %s as in transit",
    (status) => {
      expect(routeFor({ verify: verified(snapshot({ fulfillments: [latestEvent(status)] })) }).route).toBe("auto");
    },
  );

  it("judges an exception on the latest event by time, not by list order", () => {
    const f = fulfillment({
      events: [
        { status: "IN_TRANSIT", happenedAt: daysAgo(1), message: null },
        { status: "DELAYED", happenedAt: daysAgo(3), message: null },
      ],
    });
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [f] })) }).route).toBe("auto");
  });

  it("is Approval with order_cancelled for a cancelled order, even with a delivered fulfillment", () => {
    const snap = snapshot({ cancelledAt: daysAgo(1), fulfillments: [delivered()] });
    expect(routeFor({ verify: verified(snap) })).toMatchObject({ route: "approval", reasonCodes: ["order_cancelled"] });
  });
});

describe("route: stale tracking", () => {
  // Strictly more than 7 calendar days since the latest event.
  it.each([
    { eventDaysAgo: 6, stale: false },
    { eventDaysAgo: 7, stale: false },
    { eventDaysAgo: 8, stale: true },
  ])("latest event $eventDaysAgo days ago: stale is $stale", ({ eventDaysAgo, stale }) => {
    const out = routeFor({ verify: verified(snapshot({ fulfillments: [latestEvent("IN_TRANSIT", daysAgo(eventDaysAgo))] })) });
    expect(out.route).toBe(stale ? "approval" : "auto");
    expect(out.reasonCodes).toEqual(stale ? ["tracking_stale"] : []);
  });

  it.each([
    { createdDaysAgo: 7, stale: false },
    { createdDaysAgo: 8, stale: true },
  ])("a fulfillment with no events, created $createdDaysAgo days ago: stale is $stale", ({ createdDaysAgo, stale }) => {
    const f = fulfillment({ createdAt: daysAgo(createdDaysAgo), displayStatus: null, events: [] });
    const out = routeFor({ verify: verified(snapshot({ fulfillments: [f] })) });
    expect(out.reasonCodes).toEqual(stale ? ["tracking_stale"] : []);
  });

  it("does not call a delivered fulfillment stale just because its last event is old", () => {
    const f = fulfillment({ deliveredAt: daysAgo(20), events: [{ status: "DELIVERED", happenedAt: daysAgo(20), message: null }] });
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [f] })) }).reasonCodes).toEqual(["delivered_status"]);
  });

  it("reports both an exception and staleness when both hold", () => {
    const out = routeFor({ verify: verified(snapshot({ fulfillments: [latestEvent("DELAYED", daysAgo(10))] })) });
    expect(out.reasonCodes).toEqual(["delivery_exception", "tracking_stale"]);
  });
});

describe("route: several fulfillments", () => {
  it("takes the strictest result and lists every code once", () => {
    const snap = snapshot({
      fulfillments: [fulfillment(), delivered(), latestEvent("FAILURE"), latestEvent("ATTEMPTED_DELIVERY")],
    });
    const out = routeFor({ verify: verified(snap) });
    expect(out.route).toBe("approval");
    expect(out.reasonCodes).toEqual(["delivered_status", "delivery_exception"]);
  });

  it("stays Auto when every fulfillment is moving", () => {
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [fulfillment(), latestEvent("OUT_FOR_DELIVERY")] })) }).route).toBe("auto");
  });
});

describe("route: no verified order", () => {
  it("is an Auto reply asking for the order number", () => {
    const out = routeFor({ verify: { kind: "ask_order_number" } });
    expect(out).toMatchObject({ route: "auto", reasonCodes: [] });
    expect(out.draft).toEqual({ kind: "ask_order_number", tools: ["getPolicySection"] });
  });

  it("is Approval with ambiguous_order and a reply asking which order", () => {
    const out = routeFor({ verify: { kind: "ambiguous_order", snapshot: null } });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["ambiguous_order"] });
    expect(out.draft).toEqual({ kind: "ask_which_order", tools: ["getPolicySection"] });
  });

  it("Escalates an order under another email, with only the policy tool for any Draft", () => {
    const out = routeFor({ verify: { kind: "email_mismatch", snapshot: null, draftTools: ["getPolicySection"] } });
    expect(out).toMatchObject({ route: "escalate", reasonCodes: ["email_mismatch"] });
    expect(out.draft).toEqual({ kind: "hand_off", tools: ["getPolicySection"] });
  });

  it("Escalates a store outage with no Draft", () => {
    const out = routeFor({ verify: { kind: "store_unavailable", retryable: true } });
    expect(out).toMatchObject({ route: "escalate", reasonCodes: ["store_unavailable"], draft: null });
  });
});

describe("route: policy_question and combined read-only Intents", () => {
  const noOrder: VerifyOutcome = { kind: "no_order_needed", snapshot: null, draftTools: ["getPolicySection"] };

  it("is Auto for a policy question that names no order, with only the policy tool", () => {
    const out = routeFor({ intents: ["policy_question"], verify: noOrder });
    expect(out).toMatchObject({ route: "auto", reasonCodes: [] });
    expect(out.draft).toEqual({ kind: "answer", answers: ["policy_question"], tools: ["getPolicySection"] });
  });

  it("is Auto for a policy question on a verified order, with every Draft tool", () => {
    const out = routeFor({ intents: ["policy_question"] });
    expect(out.route).toBe("auto");
    expect(out.draft).toEqual({
      kind: "answer",
      answers: ["policy_question"],
      tools: ["getOrderDetails", "getTrackingHistory", "getPolicySection"],
    });
  });

  it("gives one reply routed to the strictest part when status and policy are both asked", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    const out = routeFor({ intents: ["order_status", "policy_question"], verify: verified(snap) });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"] });
    expect(out.draft).toMatchObject({ kind: "answer", answers: ["order_status", "policy_question"] });
  });

  it("is Auto when both parts are Auto", () => {
    expect(routeFor({ intents: ["order_status", "policy_question"] }).route).toBe("auto");
  });

  it("ignores the order when only the policy is asked, even if the order is delivered", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    expect(routeFor({ intents: ["policy_question"], verify: verified(snap) }).route).toBe("auto");
  });
});

describe("route: Intent combinations", () => {
  it("drops other beside a real Intent without adding a code", () => {
    const out = routeFor({ intents: ["other", "order_status"] });
    expect(out).toMatchObject({ route: "auto", reasonCodes: [] });
    expect(out.draft).toMatchObject({ answers: ["order_status"] });
  });

  it("Escalates other alone as other_intent", () => {
    const out = routeFor({ intents: ["other"], verify: { kind: "no_order_needed", snapshot: null, draftTools: ["getPolicySection"] } });
    expect(out).toMatchObject({ route: "escalate", reasonCodes: ["other_intent"] });
  });

  it.each([
    ["cancel_order", "order_status"],
    ["refund_request", "policy_question"],
    ["address_change", "cancel_order"],
  ] as const)("Escalates %s with %s as mutating_multi_intent", (a, b) => {
    expect(routeFor({ intents: [a, b] })).toMatchObject({ route: "escalate", reasonCodes: ["mutating_multi_intent"] });
  });

  it("does not count other as a second Intent beside a mutating one", () => {
    expect(routeFor({ intents: ["other", "address_change"], newAddress: GB_ADDRESS, verify: verified(unfulfilledOrder()) })).toMatchObject({
      route: "approval",
      reasonCodes: ["mutating_action"],
    });
  });
});

describe("route: model flags", () => {
  it.each([
    ["chargeback", "chargeback_threat"],
    ["legal", "legal_threat"],
    ["abuse", "abuse"],
    ["upset", "upset_customer"],
    ["prompt_injection", "prompt_injection"],
  ] as const)("Escalates the %s flag as %s", (flag, code) => {
    expect(routeFor({ flags: [flag] })).toMatchObject({ route: "escalate", reasonCodes: [code] });
  });

  it("Escalates not_customer as not_a_customer alone, with no Action and no Draft", () => {
    expect(routeFor({ flags: ["not_customer"] })).toEqual({ route: "escalate", reasonCodes: ["not_a_customer"], actions: [], draft: null });
  });

  it.each<[string, NonNullable<Parameters<typeof routeFor>[0]>]>([
    ["a confident order_status", { intents: ["order_status"], confidence: 0.99 }],
    ["a cancel that would plan an Action", { intents: ["cancel_order"], confidence: 0.99 }],
    ["an upset flag", { flags: ["upset"] }],
    ["an attachment and a long thread", { hasAttachment: true, historyTruncated: true }],
  ])("Escalates not_customer as not_a_customer alone when no risk applies: %s", (_case, input) => {
    const flags = [...(input.flags ?? []), "not_customer" as const];
    expect(routeFor({ ...input, flags })).toEqual({ route: "escalate", reasonCodes: ["not_a_customer"], actions: [], draft: null });
  });

  it.each([
    ["chargeback", "chargeback_threat"],
    ["legal", "legal_threat"],
    ["abuse", "abuse"],
    ["prompt_injection", "prompt_injection"],
  ] as const)("keeps the %s flag's %s next to not_a_customer, with no Action and no Draft", (flag, code) => {
    expect(routeFor({ flags: ["not_customer", flag] })).toEqual({ route: "escalate", reasonCodes: ["not_a_customer", code], actions: [], draft: null });
  });

  it.each<[string, NonNullable<Parameters<typeof routeFor>[0]>]>([
    ["a third inbound Message", { inboundCount: 3 }],
    ["another recent open Ticket", { otherOpenTickets: [new Date("2026-12-12T15:00:00Z")] }],
  ])("keeps repeated_contact next to not_a_customer for %s, with no Action and no Draft", (_case, input) => {
    expect(routeFor({ ...input, flags: ["not_customer"] })).toEqual({
      route: "escalate",
      reasonCodes: ["not_a_customer", "repeated_contact"],
      actions: [],
      draft: null,
    });
  });

  it("keeps every risk code next to not_a_customer in a fixed order, and drops upset and the Intent", () => {
    expect(routeFor({ intents: ["cancel_order"], flags: ["upset", "prompt_injection", "not_customer", "legal"], inboundCount: 3 })).toEqual({
      route: "escalate",
      reasonCodes: ["not_a_customer", "legal_threat", "prompt_injection", "repeated_contact"],
      actions: [],
      draft: null,
    });
  });

  it("lists every flag's code", () => {
    expect(routeFor({ flags: ["legal", "upset"] }).reasonCodes).toEqual(["legal_threat", "upset_customer"]);
  });

  it.each(["abuse", "prompt_injection"] as const)("never allows a Draft for %s", (flag) => {
    expect(routeFor({ flags: [flag, "upset"] }).draft).toBeNull();
  });

  it("allows a hand-off Draft for other Escalates, using every tool when the order is verified", () => {
    expect(routeFor({ flags: ["legal"] }).draft).toEqual({ kind: "hand_off", tools: ["getOrderDetails", "getTrackingHistory", "getPolicySection"] });
  });

  it("keeps every Escalate code when several apply", () => {
    const out = routeFor({ flags: ["legal"], intents: ["other", "order_status"], inboundCount: 3 });
    expect(out.route).toBe("escalate");
    expect(out.reasonCodes).toEqual(["legal_threat", "repeated_contact"]);
  });
});

describe("route: repeated contact", () => {
  it.each([
    { inbound: 2, escalates: false },
    { inbound: 3, escalates: true },
    { inbound: 4, escalates: true },
  ])("$inbound inbound Messages: Escalate is $escalates", ({ inbound, escalates }) => {
    const out = routeFor({ inboundCount: inbound });
    expect(out.route).toBe(escalates ? "escalate" : "auto");
    expect(out.reasonCodes).toEqual(escalates ? ["repeated_contact"] : []);
  });

  // Look back 7 calendar days in the store timezone, inclusive.
  it.each([
    { daysBack: 0, escalates: true },
    { daysBack: 7, escalates: true },
    { daysBack: 8, escalates: false },
  ])("another open Ticket $daysBack days ago: Escalate is $escalates", ({ daysBack, escalates }) => {
    const out = routeFor({ otherOpenTickets: [new Date(daysAgo(daysBack))] });
    expect(out.reasonCodes).toEqual(escalates ? ["repeated_contact"] : []);
  });

  it("counts a single recent open Ticket among old ones", () => {
    expect(routeFor({ otherOpenTickets: [new Date(daysAgo(30)), new Date(daysAgo(2))] }).route).toBe("escalate");
  });
});

describe("route: confidence", () => {
  it.each([
    { confidence: 0.85, low: false },
    { confidence: 0.8499, low: true },
    { confidence: 0, low: true },
    { confidence: 1, low: false },
  ])("confidence $confidence: low_confidence is $low", ({ confidence, low }) => {
    const out = routeFor({ confidence });
    expect(out.route).toBe(low ? "approval" : "auto");
    expect(out.reasonCodes).toEqual(low ? ["low_confidence"] : []);
  });

  it("lifts a no-order Auto reply to Approval", () => {
    expect(routeFor({ confidence: 0.5, verify: { kind: "ask_order_number" } })).toMatchObject({ route: "approval", reasonCodes: ["low_confidence"] });
  });

  it("adds nothing to a Run that is already Approval", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    expect(routeFor({ confidence: 0.1, verify: verified(snap) })).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"] });
  });

  it("never turns an Escalate into anything else or adds its code", () => {
    expect(routeFor({ confidence: 0.1, flags: ["legal"] })).toMatchObject({ route: "escalate", reasonCodes: ["legal_threat"] });
  });
});

describe("route: code-supplied floors", () => {
  it.each([
    { name: "an attachment", over: { hasAttachment: true }, code: "has_attachment" },
    { name: "a truncated body", over: { bodyTruncated: true }, code: "body_truncated" },
    { name: "a truncated history", over: { historyTruncated: true }, code: "history_truncated" },
  ] as const)("$name lifts Auto to Approval with $code", ({ over, code }) => {
    expect(routeFor(over)).toMatchObject({ route: "approval", reasonCodes: [code] });
  });

  it("adds the floor codes beside an Approval's own codes", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    const out = routeFor({ verify: verified(snap), hasAttachment: true, historyTruncated: true });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivered_status", "history_truncated", "has_attachment"] });
  });

  it("adds the floor codes beside low_confidence", () => {
    expect(routeFor({ confidence: 0.5, bodyTruncated: true }).reasonCodes).toEqual(["low_confidence", "body_truncated"]);
  });

  it("leaves an Escalate as Escalate with only its own codes", () => {
    expect(routeFor({ flags: ["upset"], hasAttachment: true, bodyTruncated: true, historyTruncated: true })).toMatchObject({
      route: "escalate",
      reasonCodes: ["upset_customer"],
    });
  });
});

describe("route: determinism", () => {
  it("gives the same answer for the same input and does not modify it", () => {
    const snap = snapshot({ fulfillments: [delivered(), latestEvent("DELAYED", daysAgo(9))] });
    const first = routeFor({ verify: verified(snap), hasAttachment: true });
    const before = JSON.stringify(snap);
    expect(routeFor({ verify: verified(snap), hasAttachment: true })).toEqual(first);
    expect(JSON.stringify(snap)).toBe(before);
  });
});

describe("route: edge cases around the read-only rules", () => {
  it("ages a fulfillment by its events, not its createdAt, once it has any", () => {
    const f = fulfillment({ createdAt: daysAgo(30), events: [{ status: "IN_TRANSIT", happenedAt: daysAgo(2), message: null }] });
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [f] })) })).toMatchObject({ route: "auto", reasonCodes: [] });
  });

  it("answers a policy question on a cancelled order without order_cancelled", () => {
    const snap = snapshot({ cancelledAt: daysAgo(1) });
    expect(routeFor({ intents: ["policy_question"], verify: verified(snap) })).toMatchObject({ route: "auto", reasonCodes: [] });
  });

  it("keeps ambiguous_order alone when confidence is also low", () => {
    expect(routeFor({ confidence: 0.2, verify: { kind: "ambiguous_order", snapshot: null } })).toMatchObject({
      route: "approval",
      reasonCodes: ["ambiguous_order"],
    });
  });
});

describe("route: delivery exceptions from the display status", () => {
  const noEvents = (displayStatus: string | null) => fulfillment({ displayStatus, events: [] });
  const withEvent = (displayStatus: string | null, eventStatus: string) =>
    fulfillment({ displayStatus, events: [{ status: eventStatus, happenedAt: daysAgo(1), message: null }] });

  it.each(["FAILURE", "ATTEMPTED_DELIVERY", "DELAYED", "READY_FOR_PICKUP", "NOT_DELIVERED", "CANCELED", "LABEL_VOIDED"])(
    "a fulfillment with no events and display status %s is Approval with delivery_exception",
    (status) => {
      const out = routeFor({ verify: verified(snapshot({ fulfillments: [noEvents(status)] })) });
      expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivery_exception"] });
    },
  );

  it.each(["FAILURE", "ATTEMPTED_DELIVERY", "DELAYED", "READY_FOR_PICKUP", "NOT_DELIVERED", "CANCELED", "LABEL_VOIDED"])(
    "display status %s beside a normal latest event is still delivery_exception",
    (status) => {
      const out = routeFor({ verify: verified(snapshot({ fulfillments: [withEvent(status, "IN_TRANSIT")] })) });
      expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivery_exception"] });
    },
  );

  it("an exception event beside a normal display status is still delivery_exception", () => {
    const out = routeFor({ verify: verified(snapshot({ fulfillments: [withEvent("IN_TRANSIT", "ATTEMPTED_DELIVERY")] })) });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivery_exception"] });
  });

  it("gives the code once when the event and the display status agree", () => {
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [withEvent("DELAYED", "DELAYED")] })) }).reasonCodes).toEqual(["delivery_exception"]);
  });

  it.each([null, "CONFIRMED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "CARRIER_PICKED_UP", "LABEL_PURCHASED", "LABEL_PRINTED", "SUBMITTED", "FULFILLED", "MARKED_AS_FULFILLED"])(
    "a fulfillment with no events and display status %s is Auto",
    (status) => {
      expect(routeFor({ verify: verified(snapshot({ fulfillments: [noEvents(status)] })) })).toMatchObject({ route: "auto", reasonCodes: [] });
    },
  );

  it("adds tracking_stale to an exception shown only by the display status when the fulfillment is old", () => {
    const f = fulfillment({ displayStatus: "ATTEMPTED_DELIVERY", createdAt: daysAgo(9), events: [] });
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [f] })) }).reasonCodes).toEqual(["delivery_exception", "tracking_stale"]);
  });

  it("lets delivered win over an exception display status", () => {
    const f = fulfillment({ displayStatus: "ATTEMPTED_DELIVERY", deliveredAt: daysAgo(1), events: [{ status: "DELIVERED", happenedAt: daysAgo(1), message: null }] });
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [f] })) }).reasonCodes).toEqual(["delivered_status"]);
  });
});

describe("route: PICKED_UP counts as delivered", () => {
  const pickedUp = (over: Partial<SnapshotFulfillment> = {}) => fulfillment({ displayStatus: "PICKED_UP", ...over });

  it.each([
    { name: "no events", events: [] },
    { name: "a normal latest event", events: [{ status: "IN_TRANSIT", happenedAt: daysAgo(1), message: null }] },
    { name: "an old latest event", events: [{ status: "IN_TRANSIT", happenedAt: daysAgo(20), message: null }] },
  ])("gives delivered_status and never tracking_stale with $name", ({ events }) => {
    const f = pickedUp({ createdAt: daysAgo(20), events });
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [f] })) })).toMatchObject({
      route: "approval",
      reasonCodes: ["delivered_status"],
    });
  });

  it("lets PICKED_UP win over an exception event", () => {
    const f = pickedUp({ events: [{ status: "READY_FOR_PICKUP", happenedAt: daysAgo(1), message: null }] });
    expect(routeFor({ verify: verified(snapshot({ fulfillments: [f] })) }).reasonCodes).toEqual(["delivered_status"]);
  });

  it("combines with a moving fulfillment as the strictest result", () => {
    const out = routeFor({ verify: verified(snapshot({ fulfillments: [fulfillment(), pickedUp()] })) });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"] });
  });
});

const unfulfilled = (over: Partial<Snapshot> = {}) =>
  snapshot({
    fulfillmentStatus: "UNFULFILLED",
    fulfillments: [],
    lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 1 }],
    ...over,
  });
const cancelAction = (refund: boolean) => ({ kind: "cancel_order", orderId: "gid://shopify/Order/1", refund });
// The default Snapshot is PAID, so a cancel refunds the captured money.
const CANCEL_ACTION = cancelAction(true);
const cancelRoute = (snap: Snapshot, over: Parameters<typeof routeFor>[0] = {}) =>
  routeFor({ intents: ["cancel_order"], verify: verified(snap), ...over });

describe("route: cancel_order", () => {
  it.each([
    { name: "an unfulfilled order", snap: unfulfilled() },
    { name: "an unfulfilled order that is paid and has no return", snap: unfulfilled({ financialStatus: "PAID", returnStatus: "NO_RETURN" }) },
    { name: "an unfulfilled order with a partial refund", snap: unfulfilled({ financialStatus: "PARTIALLY_REFUNDED" }) },
    { name: "an unfulfilled order with a declined return", snap: unfulfilled({ returnStatus: "RETURN_FAILED" }) },
    { name: "an order on hold with nothing shipped", snap: unfulfilled({ fulfillmentStatus: "ON_HOLD" }) },
    { name: "an order scheduled for fulfillment with nothing shipped", snap: unfulfilled({ fulfillmentStatus: "SCHEDULED" }) },
  ])("builds a cancel Action for Approval as mutating_action: $name", ({ snap }) => {
    expect(cancelRoute(snap)).toMatchObject({
      route: "approval",
      reasonCodes: ["mutating_action"],
      actions: [CANCEL_ACTION],
      draft: { kind: "confirm_cancel" },
    });
  });

  it.each([
    { financialStatus: "PAID", refund: true },
    { financialStatus: "PARTIALLY_PAID", refund: true },
    { financialStatus: "PARTIALLY_REFUNDED", refund: true },
    { financialStatus: "REFUNDED", refund: false },
    { financialStatus: "VOIDED", refund: false },
    { financialStatus: null, refund: false },
  ])("builds the cancel with refund: $refund when the financial status is $financialStatus", ({ financialStatus, refund }) => {
    expect(cancelRoute(unfulfilled({ financialStatus })).actions).toEqual([cancelAction(refund)]);
  });

  it("keeps mutating_action alone when the confidence is low, since the Run is already Approval", () => {
    expect(cancelRoute(unfulfilled(), { confidence: 0.3 })).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], actions: [CANCEL_ACTION] });
  });

  it("adds the floors beside mutating_action", () => {
    expect(cancelRoute(unfulfilled(), { hasAttachment: true, historyTruncated: true }).reasonCodes).toEqual([
      "mutating_action",
      "history_truncated",
      "has_attachment",
    ]);
  });

  it.each([
    { name: "payment pending", over: { financialStatus: "PENDING" } },
    { name: "payment authorized only", over: { financialStatus: "AUTHORIZED" } },
    { name: "a return requested", over: { returnStatus: "RETURN_REQUESTED" } },
    { name: "a return in progress", over: { returnStatus: "IN_PROGRESS" } },
  ])("Escalates a blocked cancel as cancel_blocked with no Action: $name", ({ over }) => {
    expect(cancelRoute(unfulfilled(over))).toMatchObject({
      route: "escalate",
      reasonCodes: ["cancel_blocked"],
      actions: [],
      draft: { kind: "hand_off" },
    });
  });

  it.each([
    { name: "a fully fulfilled order", snap: snapshot() },
    {
      name: "a partly fulfilled order",
      snap: snapshot({
        fulfillmentStatus: "PARTIALLY_FULFILLED",
        lineItems: [
          { id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 2, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 1 },
        ],
      }),
    },
    {
      name: "an order whose status says unfulfilled but one unit is fulfilled",
      snap: unfulfilled({
        lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 0 }],
      }),
    },
    { name: "a fulfilled order with a return in progress, which is a decline and not a blocked cancel", snap: snapshot({ returnStatus: "IN_PROGRESS" }) },
    { name: "a fulfilled order with a pending payment", snap: snapshot({ financialStatus: "PENDING" }) },
  ])("declines a cancel after fulfillment as a reply-only Approval with policy_decline: $name", ({ snap }) => {
    expect(cancelRoute(snap)).toMatchObject({
      route: "approval",
      reasonCodes: ["policy_decline"],
      actions: [],
      draft: { kind: "decline_cancel" },
    });
  });

  it("marks a cancel declined on a partly fulfilled order as partly, and one on a fully fulfilled order as not", () => {
    const partly = snapshot({
      fulfillmentStatus: "PARTIALLY_FULFILLED",
      lineItems: [
        { id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 0 },
        { id: "gid://shopify/LineItem/2", title: "Enamel Pin Set", quantity: 1, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 1 },
      ],
    });

    expect(cancelRoute(partly).draft).toEqual({ kind: "decline_cancel", partly: true, tools: expect.any(Array) });
    expect(cancelRoute(snapshot()).draft).toEqual({ kind: "decline_cancel", partly: false, tools: expect.any(Array) });
  });

  it("confirms an already cancelled order as Auto, with no Action", () => {
    expect(cancelRoute(snapshot({ cancelledAt: daysAgo(2), cancelReason: "CUSTOMER" }))).toMatchObject({
      route: "auto",
      reasonCodes: [],
      actions: [],
      draft: { kind: "confirm_cancelled" },
    });
  });

  it("confirms an already cancelled order even when its payment or return state would block a cancel", () => {
    expect(cancelRoute(snapshot({ cancelledAt: daysAgo(2), financialStatus: "PENDING", returnStatus: "IN_PROGRESS" }))).toMatchObject({
      route: "auto",
      actions: [],
    });
  });

  it("lifts the cancelled confirmation to Approval on low confidence", () => {
    expect(cancelRoute(snapshot({ cancelledAt: daysAgo(2) }), { confidence: 0.5 })).toMatchObject({ route: "approval", reasonCodes: ["low_confidence"] });
  });

  it("builds no Action when the order is not found, asking for the order number instead", () => {
    expect(routeFor({ intents: ["cancel_order"], verify: { kind: "ask_order_number" } })).toMatchObject({ route: "auto", actions: [], draft: { kind: "ask_order_number" } });
  });

  it("builds no Action when several orders are named", () => {
    expect(routeFor({ intents: ["cancel_order"], verify: { kind: "ambiguous_order", snapshot: null } })).toMatchObject({
      route: "approval",
      reasonCodes: ["ambiguous_order"],
      actions: [],
    });
  });

  it("builds no Action for an order under another email", () => {
    expect(routeFor({ intents: ["cancel_order"], verify: { kind: "email_mismatch", snapshot: null, draftTools: ["getPolicySection"] } })).toMatchObject({
      route: "escalate",
      reasonCodes: ["email_mismatch"],
      actions: [],
    });
  });

  it("builds no Action for a cancel that is Escalated for a flag", () => {
    expect(cancelRoute(unfulfilled(), { flags: ["legal"] })).toMatchObject({ route: "escalate", reasonCodes: ["legal_threat"], actions: [] });
  });

  it("builds no Action for a repeated contact", () => {
    expect(cancelRoute(unfulfilled(), { inboundCount: 3 })).toMatchObject({ route: "escalate", reasonCodes: ["repeated_contact"], actions: [] });
  });

  it("lets a cancel of a fulfilled order through when the policy config does not limit cancels to before fulfillment", () => {
    const loosened = { ...policyConfig, cancel: { onlyBeforeFulfillment: { ...policyConfig.cancel.onlyBeforeFulfillment, value: false } } };
    const out = route({ ...inputFor({ intents: ["cancel_order"], verify: verified(snapshot()) }), policyConfig: loosened });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], actions: [CANCEL_ACTION] });
  });
});

const TOTE = { id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 2, fulfilledQuantity: 2, refundedQuantity: 0, unfulfilledQuantity: 0 };
const MUG = { id: "gid://shopify/LineItem/2", title: "Ceramic Mug", quantity: 3, fulfilledQuantity: 3, refundedQuantity: 0, unfulfilledQuantity: 0 };
const deliveredOn = (days: number) =>
  fulfillment({ displayStatus: "DELIVERED", deliveredAt: daysAgo(days), events: [{ status: "DELIVERED", happenedAt: daysAgo(days), message: null }] });
const refundRoute = (snap: Snapshot, over: Parameters<typeof routeFor>[0] = {}) =>
  routeFor({ intents: ["refund_request"], verify: verified(snap), ...over });
const deliveredOrder = (days: number, over: Partial<Snapshot> = {}) => snapshot({ lineItems: [TOTE, MUG], fulfillments: [deliveredOn(days)], ...over });
const refundAction = (lines: unknown) => ({ kind: "refund_order", orderId: "gid://shopify/Order/1", lines });

describe("route: refund_request window and delivery", () => {
  it.each([
    { days: 0, inside: true },
    { days: 29, inside: true },
    { days: 30, inside: true },
    { days: 31, inside: false },
    { days: 45, inside: false },
  ])("a refund of a delivered order $days days after delivery is inside the window: $inside", ({ days, inside }) => {
    const out = refundRoute(deliveredOrder(days));
    if (inside) {
      expect(out).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], actions: [refundAction("whole_order")], draft: { kind: "confirm_refund" } });
    } else {
      expect(out).toMatchObject({ route: "approval", reasonCodes: ["policy_decline"], actions: [], draft: { kind: "decline_refund", reason: "outside_window" } });
    }
  });

  it("counts the window from the latest delivery when several fulfillments were delivered", () => {
    const early = deliveredOn(40);
    const late = { ...deliveredOn(10), id: "gid://shopify/Fulfillment/2" };
    expect(refundRoute(deliveredOrder(0, { fulfillments: [early, late] }))).toMatchObject({ reasonCodes: ["mutating_action"] });
    const stale = { ...deliveredOn(31), id: "gid://shopify/Fulfillment/2" };
    expect(refundRoute(deliveredOrder(0, { fulfillments: [deliveredOn(40), stale] }))).toMatchObject({ reasonCodes: ["policy_decline"], actions: [] });
  });

  it("takes the delivery day from the delivered event when the fulfillment has no deliveredAt", () => {
    const eventOnly = fulfillment({ displayStatus: "DELIVERED", deliveredAt: null, events: [{ status: "DELIVERED", happenedAt: daysAgo(30), message: null }] });
    expect(refundRoute(deliveredOrder(0, { fulfillments: [eventOnly] })).reasonCodes).toEqual(["mutating_action"]);
    const tooOld = fulfillment({ displayStatus: "DELIVERED", deliveredAt: null, events: [{ status: "DELIVERED", happenedAt: daysAgo(31), message: null }] });
    expect(refundRoute(deliveredOrder(0, { fulfillments: [tooOld] })).reasonCodes).toEqual(["policy_decline"]);
  });

  it.each([
    { name: "a fulfillment still in transit", fulfillments: [fulfillment()] },
    { name: "one delivered and one in transit fulfillment", fulfillments: [deliveredOn(2), { ...fulfillment(), id: "gid://shopify/Fulfillment/2" }] },
    { name: "a fulfilled item with no fulfillment record", fulfillments: [] },
  ])("declines a refund as policy_decline when a fulfilled unit is not delivered: $name", ({ fulfillments }) => {
    expect(refundRoute(deliveredOrder(0, { fulfillments }))).toMatchObject({
      route: "approval",
      reasonCodes: ["policy_decline"],
      actions: [],
      draft: { kind: "decline_refund", reason: "not_delivered" },
    });
  });

  it("ignores a fulfillment that was not a success when checking delivery", () => {
    const failed = { ...fulfillment({ status: "CANCELLED" }), id: "gid://shopify/Fulfillment/2" };
    expect(refundRoute(deliveredOrder(5, { fulfillments: [deliveredOn(5), failed] })).reasonCodes).toEqual(["mutating_action"]);
  });

  it.each([
    { name: "a refunded financial status", over: { financialStatus: "REFUNDED" } },
    {
      name: "every line refunded",
      over: { lineItems: [{ ...TOTE, refundedQuantity: 2 }, { ...MUG, refundedQuantity: 3 }] },
    },
    { name: "the refunded total equal to the order total", over: { totals: { orderTotal: { amount: "24.0", currencyCode: "USD" }, totalRefunded: { amount: "24.0", currencyCode: "USD" } } } },
  ])("declines a refund of an already fully refunded order as policy_decline: $name", ({ over }) => {
    expect(refundRoute(deliveredOrder(3, over))).toMatchObject({
      route: "approval",
      reasonCodes: ["policy_decline"],
      actions: [],
      draft: { kind: "decline_refund", reason: "already_refunded" },
    });
  });

  it("does not treat a partly refunded order as fully refunded", () => {
    const partly = deliveredOrder(3, { financialStatus: "PARTIALLY_REFUNDED", lineItems: [{ ...TOTE, refundedQuantity: 1 }, MUG] });
    expect(refundRoute(partly)).toMatchObject({ reasonCodes: ["mutating_action"] });
  });

  it("keeps the Approval route and adds the floors beside a refund plan", () => {
    expect(refundRoute(deliveredOrder(3), { hasAttachment: true, confidence: 0.2 }).reasonCodes).toEqual(["mutating_action", "has_attachment"]);
  });
});

describe("route: refund_request line matching", () => {
  const one = (over: Partial<typeof TOTE> = {}) => deliveredOrder(3, { lineItems: [{ ...TOTE, ...over }] });
  const many = () => deliveredOrder(3, { lineItems: [TOTE, MUG] });
  const LINE_1 = "gid://shopify/LineItem/1";
  const LINE_2 = "gid://shopify/LineItem/2";
  const mugAndLid = () => deliveredOrder(3, { lineItems: [{ ...MUG, id: LINE_1, title: "Ceramic Mug Lid" }, MUG] });

  it.each([
    { name: "no item on one line", snap: one(), items: [], lines: "whole_order" },
    { name: "no item on several lines", snap: many(), items: [], lines: "whole_order" },
    { name: "an item with no quantity on one line takes the whole line", snap: one(), items: [{ title: "Canvas Tote", quantity: null }], lines: [{ lineItemId: LINE_1, quantity: 2 }] },
    { name: "an item with a quantity on one line", snap: one(), items: [{ title: "Canvas Tote", quantity: 1 }], lines: [{ lineItemId: LINE_1, quantity: 1 }] },
    { name: "any title on a one-line order maps to that line", snap: one(), items: [{ title: "that bag I got", quantity: 2 }], lines: [{ lineItemId: LINE_1, quantity: 2 }] },
    { name: "the exact title on several lines", snap: many(), items: [{ title: "Ceramic Mug", quantity: 1 }], lines: [{ lineItemId: LINE_2, quantity: 1 }] },
    { name: "the title in other case and spacing", snap: many(), items: [{ title: "  ceramic   MUG ", quantity: null }], lines: [{ lineItemId: LINE_2, quantity: 3 }] },
    {
      name: "two items on several lines",
      snap: many(),
      items: [{ title: "Canvas Tote", quantity: 1 }, { title: "Ceramic Mug", quantity: 2 }],
      lines: [{ lineItemId: LINE_1, quantity: 1 }, { lineItemId: LINE_2, quantity: 2 }],
    },
    { name: "the full quantity bought", snap: many(), items: [{ title: "Ceramic Mug", quantity: 3 }], lines: [{ lineItemId: LINE_2, quantity: 3 }] },
    { name: "one word of the title on several lines", snap: many(), items: [{ title: "Mug", quantity: null }], lines: [{ lineItemId: LINE_2, quantity: 3 }] },
    { name: "a plural of a word of the title", snap: many(), items: [{ title: "mugs", quantity: 2 }], lines: [{ lineItemId: LINE_2, quantity: 2 }] },
    { name: "a plural with filler words", snap: many(), items: [{ title: "the two mugs", quantity: 2 }], lines: [{ lineItemId: LINE_2, quantity: 2 }] },
    { name: "the title's words in the plural", snap: many(), items: [{ title: "both Canvas Totes", quantity: null }], lines: [{ lineItemId: LINE_1, quantity: 2 }] },
    {
      name: "a plural ending in -es",
      snap: deliveredOrder(3, { lineItems: [TOTE, { ...MUG, title: "Gift Box" }] }),
      items: [{ title: "my gift boxes", quantity: 1 }],
      lines: [{ lineItemId: LINE_2, quantity: 1 }],
    },
    ...[
      { singular: "Phone Case", plural: "the phone cases" },
      { singular: "Hoodie", plural: "hoodies" },
      { singular: "Tea Cozy", plural: "tea cozies" },
      { singular: "Crème Candle", plural: "creme candles" },
    ].map(({ singular, plural }) => ({
      name: `"${plural}" for a ${singular}`,
      snap: deliveredOrder(3, { lineItems: [TOTE, { ...MUG, title: singular }] }),
      items: [{ title: plural, quantity: 1 }],
      lines: [{ lineItemId: LINE_2, quantity: 1 }],
    })),
    { name: "the exact title when another title contains it", snap: mugAndLid(), items: [{ title: "Ceramic Mug", quantity: 1 }], lines: [{ lineItemId: LINE_2, quantity: 1 }] },
    { name: "a plural with filler words that is the exact title", snap: mugAndLid(), items: [{ title: "the two ceramic mugs", quantity: 2 }], lines: [{ lineItemId: LINE_2, quantity: 2 }] },
  ])("plans the refund for the matched lines: $name", ({ snap, items, lines }) => {
    expect(refundRoute(snap, { mentionedItems: items })).toMatchObject({
      route: "approval",
      reasonCodes: ["mutating_action"],
      actions: [refundAction(lines)],
      draft: { kind: "confirm_refund" },
    });
  });

  it.each([
    { name: "a title that matches no line on several lines", snap: many(), items: [{ title: "Wool Hat", quantity: null }] },
    { name: "a word that is in no title on several lines", snap: many(), items: [{ title: "mug lids", quantity: null }] },
    {
      name: "a word shared by the titles of two lines",
      snap: deliveredOrder(3, { lineItems: [{ ...MUG, id: LINE_1, title: "Travel Mug" }, MUG] }),
      items: [{ title: "the mugs", quantity: 1 }],
    },
    { name: "a word in two titles where neither title is the mention", snap: mugAndLid(), items: [{ title: "Mug", quantity: 1 }] },
    { name: "only filler words on several lines", snap: many(), items: [{ title: "the two of them", quantity: null }] },
    { name: "a plural mention with a quantity above what was bought", snap: many(), items: [{ title: "the mugs", quantity: 4 }] },
    { name: "one matched and one unmatched item", snap: many(), items: [{ title: "Canvas Tote", quantity: 1 }, { title: "Wool Hat", quantity: null }] },
    { name: "a quantity above what was bought on one line", snap: one(), items: [{ title: "Canvas Tote", quantity: 3 }] },
    { name: "a quantity above what was bought on several lines", snap: many(), items: [{ title: "Ceramic Mug", quantity: 4 }] },
    { name: "two lines with the same title", snap: deliveredOrder(3, { lineItems: [TOTE, { ...TOTE, id: LINE_2 }] }), items: [{ title: "Canvas Tote", quantity: 1 }] },
    { name: "the same item named twice that adds up above what was bought", snap: one(), items: [{ title: "Canvas Tote", quantity: 2 }, { title: "Canvas Tote", quantity: 1 }] },
  ])("is Approval with unmatched_item and no Action: $name", ({ snap, items }) => {
    expect(refundRoute(snap, { mentionedItems: items })).toMatchObject({
      route: "approval",
      reasonCodes: ["unmatched_item"],
      actions: [],
      draft: { kind: "ask_which_item" },
    });
  });

  it("checks the items before the window, so an unmatched item outside the window is still unmatched_item", () => {
    const old = deliveredOrder(60);
    expect(refundRoute(old, { mentionedItems: [{ title: "Wool Hat", quantity: null }] }).reasonCodes).toEqual(["unmatched_item"]);
  });
});

describe("route: refund_request on an unfulfilled order", () => {
  it("plans a cancel with a refund of the captured money", () => {
    expect(refundRoute(unfulfilled())).toMatchObject({
      route: "approval",
      reasonCodes: ["mutating_action"],
      actions: [cancelAction(true)],
      draft: { kind: "confirm_cancel" },
    });
  });

  it("plans a cancel without a refund when nothing was captured", () => {
    expect(refundRoute(unfulfilled({ financialStatus: null })).actions).toEqual([cancelAction(false)]);
  });

  it("Escalates a blocked cancel as cancel_blocked", () => {
    expect(refundRoute(unfulfilled({ returnStatus: "RETURN_REQUESTED" }))).toMatchObject({ route: "escalate", reasonCodes: ["cancel_blocked"], actions: [] });
  });

  it("still asks which item when a mentioned item matches no line", () => {
    const snap = unfulfilled({
      lineItems: [
        { id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 1 },
        { id: "gid://shopify/LineItem/2", title: "Ceramic Mug", quantity: 1, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 1 },
      ],
    });
    expect(refundRoute(snap, { mentionedItems: [{ title: "Wool Hat", quantity: null }] })).toMatchObject({ reasonCodes: ["unmatched_item"], actions: [] });
  });

  it("declines a refund of an unfulfilled order that is already fully refunded", () => {
    expect(refundRoute(unfulfilled({ financialStatus: "REFUNDED" }))).toMatchObject({ reasonCodes: ["policy_decline"], actions: [], draft: { kind: "decline_refund" } });
  });

  const twoLines = () =>
    unfulfilled({
      lineItems: [
        { id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 1 },
        { id: "gid://shopify/LineItem/2", title: "Ceramic Mug", quantity: 2, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 2 },
      ],
    });
  const needsReview = { route: "escalate", reasonCodes: ["refund_needs_review"], actions: [], draft: { kind: "hand_off" } };

  it.each([
    { name: "one of two lines", items: [{ title: "Canvas Tote", quantity: null }] },
    { name: "part of the quantity of a line", items: [{ title: "Ceramic Mug", quantity: 1 }, { title: "Canvas Tote", quantity: null }] },
  ])("Escalates as refund_needs_review when the customer named only some items: $name", ({ items }) => {
    expect(refundRoute(twoLines(), { mentionedItems: items })).toMatchObject(needsReview);
  });

  it("Escalates part of one line's quantity on a one-line unfulfilled order", () => {
    const snap = unfulfilled({
      lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 2, fulfilledQuantity: 0, refundedQuantity: 0, unfulfilledQuantity: 2 }],
    });
    expect(refundRoute(snap, { mentionedItems: [{ title: "Canvas Tote", quantity: 1 }] })).toMatchObject(needsReview);
  });

  it("plans the cancel when the named items cover every unit of the order", () => {
    const items = [{ title: "Canvas Tote", quantity: null }, { title: "Ceramic Mug", quantity: 2 }];
    expect(refundRoute(twoLines(), { mentionedItems: items })).toMatchObject({ route: "approval", actions: [cancelAction(true)] });
  });

  it("Escalates a partly fulfilled order as refund_needs_review, never refunding units that may still ship", () => {
    const partly = snapshot({
      fulfillmentStatus: "PARTIALLY_FULFILLED",
      lineItems: [{ ...TOTE, fulfilledQuantity: 1, unfulfilledQuantity: 1 }],
      fulfillments: [deliveredOn(3)],
    });
    expect(refundRoute(partly)).toMatchObject(needsReview);
  });

  it("Escalates a delivered fulfillment that has no delivery date and no delivered event", () => {
    const undated = fulfillment({ displayStatus: "DELIVERED", deliveredAt: null, events: [] });
    expect(refundRoute(deliveredOrder(0, { fulfillments: [undated] }))).toMatchObject(needsReview);
  });
});

describe("route: refund_request on a cancelled order", () => {
  const cancelled = (over: Partial<Snapshot> = {}) => snapshot({ cancelledAt: daysAgo(2), cancelReason: "CUSTOMER", fulfillmentStatus: "UNFULFILLED", fulfillments: [], ...over });

  it("is policy_decline when the order is fully refunded", () => {
    expect(refundRoute(cancelled({ financialStatus: "REFUNDED" }))).toMatchObject({
      route: "approval",
      reasonCodes: ["policy_decline"],
      actions: [],
      draft: { kind: "decline_refund", reason: "already_refunded" },
    });
  });

  it("is order_cancelled, reply-only, when the order is not fully refunded", () => {
    expect(refundRoute(cancelled())).toMatchObject({ route: "approval", reasonCodes: ["order_cancelled"], actions: [], draft: { kind: "cancelled_refund" } });
  });

  it("is order_cancelled for a cancelled order that is only partly refunded", () => {
    expect(refundRoute(cancelled({ financialStatus: "PARTIALLY_REFUNDED" })).reasonCodes).toEqual(["order_cancelled"]);
  });

  it("does not look at the items, the window or a blocked cancel", () => {
    const snap = cancelled({ returnStatus: "IN_PROGRESS", financialStatus: "PENDING", fulfillmentStatus: "FULFILLED", fulfillments: [deliveredOn(90)] });
    expect(refundRoute(snap, { mentionedItems: [{ title: "Wool Hat", quantity: 9 }] }).reasonCodes).toEqual(["order_cancelled"]);
  });
});

describe("route: refund_request before an order is verified", () => {
  it("asks for the order number as Auto when none is verified", () => {
    expect(routeFor({ intents: ["refund_request"], verify: { kind: "ask_order_number" } })).toMatchObject({ route: "auto", actions: [], draft: { kind: "ask_order_number" } });
  });

  it("asks which order as Approval when several are named", () => {
    expect(routeFor({ intents: ["refund_request"], verify: { kind: "ambiguous_order", snapshot: null } })).toMatchObject({
      route: "approval",
      reasonCodes: ["ambiguous_order"],
      actions: [],
    });
  });

  it("builds no refund for a refund request that is Escalated for a flag", () => {
    expect(refundRoute(deliveredOrder(3), { flags: ["chargeback"] })).toMatchObject({ route: "escalate", reasonCodes: ["chargeback_threat"], actions: [] });
  });

  it("honours a refund window set in the verify outcome", () => {
    const verify = { kind: "verified", snapshot: deliveredOrder(20), refundWindowDays: 14 } as const;
    expect(routeFor({ intents: ["refund_request"], verify })).toMatchObject({ reasonCodes: ["policy_decline"] });
  });
});

describe("route: address_change on a verified order", () => {
  const addressRoute = (snap: Snapshot, newAddress: Extracted["newAddress"], over: Parameters<typeof inputFor>[0] = {}) =>
    routeFor({ intents: ["address_change"], verify: verified(snap), newAddress, ...over });

  it("plans an update Action for an unfulfilled order with a complete address, as Approval with mutating_action", () => {
    expect(addressRoute(unfulfilledOrder(), GB_ADDRESS)).toEqual({
      route: "approval",
      reasonCodes: ["mutating_action"],
      actions: [
        {
          kind: "update_shipping_address",
          orderId: "gid://shopify/Order/1",
          address: { address1: "12 Elm Road", address2: null, city: "Leeds", provinceCode: null, zip: "LS1 4AB", countryCode: "GB" },
        },
      ],
      draft: { kind: "confirm_address_change", tools: ["getOrderDetails", "getTrackingHistory", "getPolicySection"] },
    });
  });

  it("plans the update for a US address with its state code", () => {
    const snap = unfulfilledOrder({ shippingAddress: { ...unfulfilledOrder().shippingAddress!, countryCode: "US", country: "United States" } });
    expect(addressRoute(snap, { ...US_ADDRESS, provinceCode: "Illinois" }).actions).toEqual([
      {
        kind: "update_shipping_address",
        orderId: "gid://shopify/Order/1",
        address: { address1: "500 Main St", address2: "Apt 4", city: "Springfield", provinceCode: "IL", zip: "62701", countryCode: "US" },
      },
    ]);
  });

  const usOrder = () => unfulfilledOrder({ shippingAddress: { ...unfulfilledOrder().shippingAddress!, countryCode: "US", country: "United States" } });
  const canadianOrder = () =>
    unfulfilledOrder({ shippingAddress: { ...unfulfilledOrder().shippingAddress!, province: "Ontario", provinceCode: "ON", countryCode: "CA", country: "Canada" } });
  const TORONTO = { line1: "200 Bay Street", line2: null, city: "Toronto", provinceCode: "ON", postcode: "M5J 2J2", countryCode: "CA" };
  const plannedTo = (result: ReturnType<typeof addressRoute>) => {
    const action = result.actions[0];
    return action?.kind === "update_shipping_address" ? { provinceCode: action.address.provinceCode, countryCode: action.address.countryCode } : null;
  };

  it.each([
    ["Ontario's code outside the US", canadianOrder, TORONTO, { provinceCode: "ON", countryCode: "CA" }],
    ["a code given with its country part", canadianOrder, { ...TORONTO, provinceCode: "CA-ON" }, { provinceCode: "ON", countryCode: "CA" }],
    ["a lower-case code", canadianOrder, { ...TORONTO, provinceCode: " on " }, { provinceCode: "ON", countryCode: "CA" }],
    ["D.C.'s code", usOrder, { ...US_ADDRESS, provinceCode: "DC" }, { provinceCode: "DC", countryCode: "US" }],
    ["a US code with its country part", usOrder, { ...US_ADDRESS, provinceCode: "US-IL" }, { provinceCode: "IL", countryCode: "US" }],
    ["USA as the country", usOrder, { ...US_ADDRESS, countryCode: "USA" }, { provinceCode: "IL", countryCode: "US" }],
    ["U.S.A. as the country", usOrder, { ...US_ADDRESS, countryCode: "u.s.a." }, { provinceCode: "IL", countryCode: "US" }],
  ])("plans the update with the province code for %s, as Approval", (_name, order, newAddress, to) => {
    const result = addressRoute(order(), newAddress);
    expect(result).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"] });
    expect(plannedTo(result)).toEqual(to);
  });

  it("drops a province outside the US that is a name rather than a code, and still plans the update", () => {
    expect(plannedTo(addressRoute(canadianOrder(), { ...TORONTO, provinceCode: "Ontario" }))).toEqual({ provinceCode: null, countryCode: "CA" });
  });

  it("compares country codes whatever their case", () => {
    expect(addressRoute(unfulfilledOrder(), { ...GB_ADDRESS, countryCode: "gb" })).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"] });
  });

  it.each([
    ["no address given", null],
    ["a missing line 1", { ...GB_ADDRESS, line1: null }],
    ["a missing city", { ...GB_ADDRESS, city: null }],
    ["a missing postcode", { ...GB_ADDRESS, postcode: null }],
    ["a missing country", { ...GB_ADDRESS, countryCode: null }],
    ["a US address without a state", { ...GB_ADDRESS, countryCode: "US" }],
  ])("asks for the full address as Auto with no Action: %s", (_name, newAddress) => {
    const snap = unfulfilledOrder({ shippingAddress: { ...unfulfilledOrder().shippingAddress!, countryCode: newAddress?.countryCode === "US" ? "US" : "GB" } });
    expect(addressRoute(snap, newAddress)).toEqual({
      route: "auto",
      reasonCodes: [],
      actions: [],
      draft: { kind: "ask_full_address", tools: ["getPolicySection"] },
    });
  });

  it("lifts the ask for the full address to Approval on low confidence", () => {
    expect(addressRoute(unfulfilledOrder(), null, { confidence: 0.4 })).toMatchObject({ route: "approval", reasonCodes: ["low_confidence"], actions: [] });
  });

  it("Escalates a different country as cross_country_address, with no Action", () => {
    expect(addressRoute(unfulfilledOrder(), { ...GB_ADDRESS, countryCode: "FR" })).toMatchObject({
      route: "escalate",
      reasonCodes: ["cross_country_address"],
      actions: [],
      draft: { kind: "hand_off" },
    });
  });

  it("Escalates a different country even when the rest of the address is incomplete", () => {
    expect(addressRoute(unfulfilledOrder(), { ...GB_ADDRESS, countryCode: "FR", postcode: null })).toMatchObject({ reasonCodes: ["cross_country_address"] });
  });

  it.each([
    ["a fully fulfilled order", snapshot({ shippingAddress: unfulfilledOrder().shippingAddress })],
    [
      "a partly fulfilled order",
      unfulfilledOrder({
        fulfillmentStatus: "PARTIALLY_FULFILLED",
        lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 2, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 1 }],
      }),
    ],
  ])("Escalates %s as address_after_fulfillment, whatever the address", (_name, snap) => {
    for (const newAddress of [GB_ADDRESS, null, { ...GB_ADDRESS, countryCode: "FR" }]) {
      expect(addressRoute(snap, newAddress)).toMatchObject({ route: "escalate", reasonCodes: ["address_after_fulfillment"], actions: [] });
    }
  });

  it.each([
    ["no shipping address", null],
    ["a shipping address with no country", { ...unfulfilledOrder().shippingAddress!, countryCode: null }],
  ])("Escalates an order with %s as no_shipping_address rather than guess", (_name, shippingAddress) => {
    expect(addressRoute(unfulfilledOrder({ shippingAddress }), GB_ADDRESS)).toMatchObject({
      route: "escalate",
      reasonCodes: ["no_shipping_address"],
      actions: [],
    });
  });

  it("only notes a cancelled order as cancelled, with no Action", () => {
    const snap = unfulfilledOrder({ cancelledAt: daysAgo(1) });
    expect(addressRoute(snap, GB_ADDRESS)).toEqual({
      route: "approval",
      reasonCodes: ["order_cancelled"],
      actions: [],
      draft: { kind: "confirm_cancelled", tools: ["getOrderDetails", "getTrackingHistory", "getPolicySection"] },
    });
  });

  it("follows the address-change rules in the policy config", () => {
    const loose = { ...policyConfig, addressChange: { sameCountryOnly: { ...policyConfig.addressChange.sameCountryOnly, value: false }, onlyBeforeFulfillment: { ...policyConfig.addressChange.onlyBeforeFulfillment, value: false } } };
    const open = { ...inputFor({ intents: ["address_change"], verify: verified(snapshot({ shippingAddress: unfulfilledOrder().shippingAddress })), newAddress: { ...GB_ADDRESS, countryCode: "FR" } }), policyConfig: loose };
    expect(route(open)).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"] });
    const noAddress = { ...open, verify: verified(unfulfilledOrder({ shippingAddress: null })) };
    expect(route(noAddress)).toMatchObject({ route: "escalate", reasonCodes: ["no_shipping_address"] });
  });

  it("floors the planned Action at Approval, keeping mutating_action, for an attachment", () => {
    expect(addressRoute(unfulfilledOrder(), GB_ADDRESS, { hasAttachment: true })).toMatchObject({ route: "approval", reasonCodes: ["mutating_action", "has_attachment"] });
  });

  it("asks for the order number as Auto when none is verified", () => {
    expect(routeFor({ intents: ["address_change"], verify: { kind: "ask_order_number" } })).toMatchObject({ route: "auto", actions: [], draft: { kind: "ask_order_number" } });
  });
});
