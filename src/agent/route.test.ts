import { describe, expect, it } from "vitest";
import type { Snapshot, SnapshotFulfillment } from "../store/snapshot";
import { policyConfig } from "../store/policy";
import { agentConfig } from "./config";
import { UNHANDLED_INTENT_CODE, type Intent, type ModelFlag } from "./result";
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
} = {}) => {
  const input: RouteInput = {
    classification: { intents: over.intents ?? ["order_status"], confidence: over.confidence ?? 0.95, flags: over.flags ?? [] },
    facts: {
      inboundCount: over.inboundCount ?? 1,
      hasAttachment: over.hasAttachment ?? false,
      bodyTruncated: over.bodyTruncated ?? false,
      historyTruncated: over.historyTruncated ?? false,
    },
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
    expect(routeFor({ intents: ["other", "refund_request"] })).toMatchObject({ route: "escalate", reasonCodes: [UNHANDLED_INTENT_CODE] });
  });

  it("Escalates a lone mutating Intent with the temporary code until it is routed", () => {
    expect(routeFor({ intents: ["refund_request"] })).toMatchObject({ route: "escalate", reasonCodes: [UNHANDLED_INTENT_CODE] });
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
    const loosened = { cancel: { onlyBeforeFulfillment: { ...policyConfig.cancel.onlyBeforeFulfillment, value: false } } };
    const out = route({ ...inputFor({ intents: ["cancel_order"], verify: verified(snapshot()) }), policyConfig: loosened });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["mutating_action"], actions: [CANCEL_ACTION] });
  });
});
