import { describe, expect, it } from "vitest";
import type { Snapshot, SnapshotFulfillment } from "../store/snapshot";
import { agentConfig } from "./config";
import type { Intent, ModelFlag } from "./result";
import { route, type RouteInput } from "./route";
import type { VerifyOutcome } from "./verify";

const ZONE = "America/New_York";
// 15:00Z is 10:00 in New York, so every "N days ago" below lands on the store day `N` before 14 December.
const NOW = new Date("2026-12-14T15:00:00Z");

/** An instant `days` store-calendar days before NOW, at noon store time. */
const daysAgo = (days: number) =>
  Temporal.ZonedDateTime.from("2026-12-14T12:00:00[America/New_York]").subtract({ days }).toInstant().toString();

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

const run = (over: {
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
  };
  return route(input);
};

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
    const out = run({ verify: verified(snap) });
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
    const out = run({ verify: verified(snapshot({ fulfillments: [delivered()] })) });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"] });
  });

  it.each(["FAILURE", "ATTEMPTED_DELIVERY", "DELAYED", "READY_FOR_PICKUP"])(
    "is Approval with delivery_exception when the latest event is %s",
    (status) => {
      const out = run({ verify: verified(snapshot({ fulfillments: [latestEvent(status)] })) });
      expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivery_exception"] });
    },
  );

  it.each(["LABEL_PURCHASED", "LABEL_PRINTED", "CONFIRMED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "CARRIER_PICKED_UP"])(
    "treats latest event %s as in transit",
    (status) => {
      expect(run({ verify: verified(snapshot({ fulfillments: [latestEvent(status)] })) }).route).toBe("auto");
    },
  );

  it("judges an exception on the latest event by time, not by list order", () => {
    const f = fulfillment({
      events: [
        { status: "IN_TRANSIT", happenedAt: daysAgo(1), message: null },
        { status: "DELAYED", happenedAt: daysAgo(3), message: null },
      ],
    });
    expect(run({ verify: verified(snapshot({ fulfillments: [f] })) }).route).toBe("auto");
  });

  it("is Approval with order_cancelled for a cancelled order, even with a delivered fulfillment", () => {
    const snap = snapshot({ cancelledAt: daysAgo(1), fulfillments: [delivered()] });
    expect(run({ verify: verified(snap) })).toMatchObject({ route: "approval", reasonCodes: ["order_cancelled"] });
  });
});

describe("route: stale tracking", () => {
  // Strictly more than 7 calendar days since the latest event.
  it.each([
    { eventDaysAgo: 6, stale: false },
    { eventDaysAgo: 7, stale: false },
    { eventDaysAgo: 8, stale: true },
  ])("latest event $eventDaysAgo days ago: stale is $stale", ({ eventDaysAgo, stale }) => {
    const out = run({ verify: verified(snapshot({ fulfillments: [latestEvent("IN_TRANSIT", daysAgo(eventDaysAgo))] })) });
    expect(out.route).toBe(stale ? "approval" : "auto");
    expect(out.reasonCodes).toEqual(stale ? ["tracking_stale"] : []);
  });

  it.each([
    { createdDaysAgo: 7, stale: false },
    { createdDaysAgo: 8, stale: true },
  ])("a fulfillment with no events, created $createdDaysAgo days ago: stale is $stale", ({ createdDaysAgo, stale }) => {
    const f = fulfillment({ createdAt: daysAgo(createdDaysAgo), displayStatus: null, events: [] });
    const out = run({ verify: verified(snapshot({ fulfillments: [f] })) });
    expect(out.reasonCodes).toEqual(stale ? ["tracking_stale"] : []);
  });

  it("does not call a delivered fulfillment stale just because its last event is old", () => {
    const f = fulfillment({ deliveredAt: daysAgo(20), events: [{ status: "DELIVERED", happenedAt: daysAgo(20), message: null }] });
    expect(run({ verify: verified(snapshot({ fulfillments: [f] })) }).reasonCodes).toEqual(["delivered_status"]);
  });

  it("reports both an exception and staleness when both hold", () => {
    const out = run({ verify: verified(snapshot({ fulfillments: [latestEvent("DELAYED", daysAgo(10))] })) });
    expect(out.reasonCodes).toEqual(["delivery_exception", "tracking_stale"]);
  });
});

describe("route: several fulfillments", () => {
  it("takes the strictest result and lists every code once", () => {
    const snap = snapshot({
      fulfillments: [fulfillment(), delivered(), latestEvent("FAILURE"), latestEvent("ATTEMPTED_DELIVERY")],
    });
    const out = run({ verify: verified(snap) });
    expect(out.route).toBe("approval");
    expect(out.reasonCodes).toEqual(["delivered_status", "delivery_exception"]);
  });

  it("stays Auto when every fulfillment is moving", () => {
    expect(run({ verify: verified(snapshot({ fulfillments: [fulfillment(), latestEvent("OUT_FOR_DELIVERY")] })) }).route).toBe("auto");
  });
});

describe("route: no verified order", () => {
  it("is an Auto reply asking for the order number", () => {
    const out = run({ verify: { kind: "ask_order_number" } });
    expect(out).toMatchObject({ route: "auto", reasonCodes: [] });
    expect(out.draft).toEqual({ kind: "ask_order_number", tools: ["getPolicySection"] });
  });

  it("is Approval with ambiguous_order and a reply asking which order", () => {
    const out = run({ verify: { kind: "ambiguous_order", snapshot: null } });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["ambiguous_order"] });
    expect(out.draft).toEqual({ kind: "ask_which_order", tools: ["getPolicySection"] });
  });

  it("Escalates an order under another email, with only the policy tool for any Draft", () => {
    const out = run({ verify: { kind: "email_mismatch", snapshot: null, draftTools: ["getPolicySection"] } });
    expect(out).toMatchObject({ route: "escalate", reasonCodes: ["email_mismatch"] });
    expect(out.draft).toEqual({ kind: "hand_off", tools: ["getPolicySection"] });
  });

  it("Escalates a store outage with no Draft", () => {
    const out = run({ verify: { kind: "store_unavailable", retryable: true } });
    expect(out).toMatchObject({ route: "escalate", reasonCodes: ["store_unavailable"], draft: null });
  });
});

describe("route: policy_question and combined read-only Intents", () => {
  const noOrder: VerifyOutcome = { kind: "no_order_needed", snapshot: null, draftTools: ["getPolicySection"] };

  it("is Auto for a policy question that names no order, with only the policy tool", () => {
    const out = run({ intents: ["policy_question"], verify: noOrder });
    expect(out).toMatchObject({ route: "auto", reasonCodes: [] });
    expect(out.draft).toEqual({ kind: "answer", answers: ["policy_question"], tools: ["getPolicySection"] });
  });

  it("is Auto for a policy question on a verified order, with every Draft tool", () => {
    const out = run({ intents: ["policy_question"] });
    expect(out.route).toBe("auto");
    expect(out.draft).toEqual({
      kind: "answer",
      answers: ["policy_question"],
      tools: ["getOrderDetails", "getTrackingHistory", "getPolicySection"],
    });
  });

  it("gives one reply routed to the strictest part when status and policy are both asked", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    const out = run({ intents: ["order_status", "policy_question"], verify: verified(snap) });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"] });
    expect(out.draft).toMatchObject({ kind: "answer", answers: ["order_status", "policy_question"] });
  });

  it("is Auto when both parts are Auto", () => {
    expect(run({ intents: ["order_status", "policy_question"] }).route).toBe("auto");
  });

  it("ignores the order when only the policy is asked, even if the order is delivered", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    expect(run({ intents: ["policy_question"], verify: verified(snap) }).route).toBe("auto");
  });
});

describe("route: Intent combinations", () => {
  it("drops other beside a real Intent without adding a code", () => {
    const out = run({ intents: ["other", "order_status"] });
    expect(out).toMatchObject({ route: "auto", reasonCodes: [] });
    expect(out.draft).toMatchObject({ answers: ["order_status"] });
  });

  it("Escalates other alone as other_intent", () => {
    const out = run({ intents: ["other"], verify: { kind: "no_order_needed", snapshot: null, draftTools: ["getPolicySection"] } });
    expect(out).toMatchObject({ route: "escalate", reasonCodes: ["other_intent"] });
  });

  it.each([
    ["cancel_order", "order_status"],
    ["refund_request", "policy_question"],
    ["address_change", "cancel_order"],
  ] as const)("Escalates %s with %s as mutating_multi_intent", (a, b) => {
    expect(run({ intents: [a, b] })).toMatchObject({ route: "escalate", reasonCodes: ["mutating_multi_intent"] });
  });

  it("does not count other as a second Intent beside a mutating one", () => {
    expect(() => run({ intents: ["other", "cancel_order"] })).toThrow(/not routed yet/);
  });

  it("refuses to guess the Route of a lone mutating Intent until it is routed", () => {
    expect(() => run({ intents: ["refund_request"] })).toThrow(/not routed yet/);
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
    expect(run({ flags: [flag] })).toMatchObject({ route: "escalate", reasonCodes: [code] });
  });

  it("lists every flag's code", () => {
    expect(run({ flags: ["legal", "upset"] }).reasonCodes).toEqual(["legal_threat", "upset_customer"]);
  });

  it.each(["abuse", "prompt_injection"] as const)("never allows a Draft for %s", (flag) => {
    expect(run({ flags: [flag, "upset"] }).draft).toBeNull();
  });

  it("allows a hand-off Draft for other Escalates, using every tool when the order is verified", () => {
    expect(run({ flags: ["legal"] }).draft).toEqual({ kind: "hand_off", tools: ["getOrderDetails", "getTrackingHistory", "getPolicySection"] });
  });

  it("keeps every Escalate code when several apply", () => {
    const out = run({ flags: ["legal"], intents: ["other", "order_status"], inboundCount: 3 });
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
    const out = run({ inboundCount: inbound });
    expect(out.route).toBe(escalates ? "escalate" : "auto");
    expect(out.reasonCodes).toEqual(escalates ? ["repeated_contact"] : []);
  });

  // Look back 7 calendar days in the store timezone, inclusive.
  it.each([
    { daysBack: 0, escalates: true },
    { daysBack: 7, escalates: true },
    { daysBack: 8, escalates: false },
  ])("another open Ticket $daysBack days ago: Escalate is $escalates", ({ daysBack, escalates }) => {
    const out = run({ otherOpenTickets: [new Date(daysAgo(daysBack))] });
    expect(out.reasonCodes).toEqual(escalates ? ["repeated_contact"] : []);
  });

  it("counts a single recent open Ticket among old ones", () => {
    expect(run({ otherOpenTickets: [new Date(daysAgo(30)), new Date(daysAgo(2))] }).route).toBe("escalate");
  });
});

describe("route: confidence", () => {
  it.each([
    { confidence: 0.85, low: false },
    { confidence: 0.8499, low: true },
    { confidence: 0, low: true },
    { confidence: 1, low: false },
  ])("confidence $confidence: low_confidence is $low", ({ confidence, low }) => {
    const out = run({ confidence });
    expect(out.route).toBe(low ? "approval" : "auto");
    expect(out.reasonCodes).toEqual(low ? ["low_confidence"] : []);
  });

  it("lifts a no-order Auto reply to Approval", () => {
    expect(run({ confidence: 0.5, verify: { kind: "ask_order_number" } })).toMatchObject({ route: "approval", reasonCodes: ["low_confidence"] });
  });

  it("adds nothing to a Run that is already Approval", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    expect(run({ confidence: 0.1, verify: verified(snap) })).toMatchObject({ route: "approval", reasonCodes: ["delivered_status"] });
  });

  it("never turns an Escalate into anything else or adds its code", () => {
    expect(run({ confidence: 0.1, flags: ["legal"] })).toMatchObject({ route: "escalate", reasonCodes: ["legal_threat"] });
  });
});

describe("route: code-supplied floors", () => {
  it.each([
    { name: "an attachment", over: { hasAttachment: true }, code: "has_attachment" },
    { name: "a truncated body", over: { bodyTruncated: true }, code: "body_truncated" },
    { name: "a truncated history", over: { historyTruncated: true }, code: "history_truncated" },
  ] as const)("$name lifts Auto to Approval with $code", ({ over, code }) => {
    expect(run(over)).toMatchObject({ route: "approval", reasonCodes: [code] });
  });

  it("adds the floor codes beside an Approval's own codes", () => {
    const snap = snapshot({ fulfillments: [delivered()] });
    const out = run({ verify: verified(snap), hasAttachment: true, historyTruncated: true });
    expect(out).toMatchObject({ route: "approval", reasonCodes: ["delivered_status", "history_truncated", "has_attachment"] });
  });

  it("adds the floor codes beside low_confidence", () => {
    expect(run({ confidence: 0.5, bodyTruncated: true }).reasonCodes).toEqual(["low_confidence", "body_truncated"]);
  });

  it("leaves an Escalate as Escalate with only its own codes", () => {
    expect(run({ flags: ["upset"], hasAttachment: true, bodyTruncated: true, historyTruncated: true })).toMatchObject({
      route: "escalate",
      reasonCodes: ["upset_customer"],
    });
  });
});

describe("route: determinism", () => {
  it("gives the same answer for the same input and does not modify it", () => {
    const snap = snapshot({ fulfillments: [delivered(), latestEvent("DELAYED", daysAgo(9))] });
    const first = run({ verify: verified(snap), hasAttachment: true });
    const before = JSON.stringify(snap);
    expect(run({ verify: verified(snap), hasAttachment: true })).toEqual(first);
    expect(JSON.stringify(snap)).toBe(before);
  });
});
