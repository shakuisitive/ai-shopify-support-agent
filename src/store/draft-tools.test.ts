import { describe, expect, it } from "vitest";
import { createDraftTools } from "./draft-tools";
import { parsePolicy } from "./policy/loader";
import { formatInZone } from "./time";
import type { Snapshot } from "./snapshot";
import { states } from "./testing/snapshot-states";

const TZ = "America/New_York";
const policy = parsePolicy("## Returns {#returns}\nReturn within 30 days.\n");
const OPTS = { timeZone: TZ, policy };
const byLabel = (label: string): Snapshot => {
  const s = states.find((x) => x.label === label);
  if (!s) throw new Error(`no state ${label}`);
  return s.expected;
};

type Tools = ReturnType<typeof createDraftTools>;

async function call(tools: Tools, name: "getOrderDetails" | "getTrackingHistory" | "getPolicySection", input: object = {}) {
  const t = tools[name];
  if (!t?.execute) throw new Error(`${name} missing`);
  return t.execute(input as never, { toolCallId: "1", messages: [] } as never);
}

describe("createDraftTools", () => {
  it("registers only getPolicySection without a verified order", () => {
    expect(Object.keys(createDraftTools(null, OPTS))).toEqual(["getPolicySection"]);
  });

  it("registers all three tools with a snapshot", () => {
    expect(Object.keys(createDraftTools(byLabel("unfulfilled"), OPTS))).toEqual([
      "getOrderDetails",
      "getTrackingHistory",
      "getPolicySection",
    ]);
  });
});

describe("getPolicySection", () => {
  it("returns id, title and text, with or without an order", async () => {
    const expected = { id: "returns", title: "Returns", text: "Return within 30 days." };
    expect(await call(createDraftTools(null, OPTS), "getPolicySection", { id: "returns" })).toEqual(expected);
    expect(await call(createDraftTools(byLabel("unfulfilled"), OPTS), "getPolicySection", { id: "returns" })).toEqual(expected);
  });

  it("returns unknown_section for an unknown id", async () => {
    expect(await call(createDraftTools(null, OPTS), "getPolicySection", { id: "nope" })).toEqual({ error: "unknown_section" });
  });
});

describe("getOrderDetails", () => {
  it("returns per-line state, refund state, totals and the delivered date", async () => {
    const out = await call(createDraftTools(byLabel("partly refunded"), OPTS), "getOrderDetails");
    expect(out).toEqual({
      orderNumber: "#5012",
      customerFirstName: "Erin",
      fulfillmentStatus: "FULFILLED",
      financialStatus: "PARTIALLY_REFUNDED",
      cancelledAt: null,
      deliveredAt: "2026-11-30 12:40 -05:00",
      lineItems: [
        { title: "Ceramic Mug", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 1, unfulfilledQuantity: 0 },
        { title: "Canvas Tote", quantity: 1, fulfilledQuantity: 1, refundedQuantity: 0, unfulfilledQuantity: 0 },
      ],
      orderTotal: { amount: "42.0", currencyCode: "USD" },
      totalRefunded: { amount: "18.0", currencyCode: "USD" },
      refunds: [{ createdAt: "2026-12-24 15:27 -05:00", amount: { amount: "18.0", currencyCode: "USD" } }],
    });
  });

  it("reports the delivered date and cancel time in the store timezone", async () => {
    const delivered = await call(
      createDraftTools(byLabel("partly fulfilled with two fulfillments"), OPTS),
      "getOrderDetails",
    );
    expect(delivered).toMatchObject({ deliveredAt: "2026-12-12 05:15 -05:00", fulfillmentStatus: "PARTIALLY_FULFILLED" });
    const cancelled = await call(createDraftTools(byLabel("cancelled"), OPTS), "getOrderDetails");
    expect(cancelled).toMatchObject({ cancelledAt: "2026-12-13 19:04 -05:00", financialStatus: "REFUNDED" });
  });
});

describe("getTrackingHistory", () => {
  it("returns every fulfillment with events, carrier, tracking URL and estimate", async () => {
    const out = await call(
      createDraftTools(byLabel("partly fulfilled with two fulfillments"), OPTS),
      "getTrackingHistory",
    );
    expect(out).toEqual({
      fulfillments: [
        {
          carrier: "Parcelway",
          trackingUrl: "https://parcelway.example/track/PW0000000001",
          estimatedDelivery: null,
          events: [
            { status: "IN_TRANSIT", dateTime: "2026-12-08 04:00 -05:00", message: "Departed origin hub" },
            { status: "OUT_FOR_DELIVERY", dateTime: "2026-12-11 02:30 -05:00", message: "Out for delivery" },
          ],
        },
        {
          carrier: "Parcelway",
          trackingUrl: "https://parcelway.example/track/PW0000000002",
          estimatedDelivery: "2026-12-12 07:00 -05:00",
          events: [
            { status: "IN_TRANSIT", dateTime: "2026-12-09 04:00 -05:00", message: "Departed origin hub" },
            { status: "DELIVERED", dateTime: "2026-12-12 05:15 -05:00", message: "Delivered to front door" },
          ],
        },
      ],
    });
  });

  it("returns an empty list for an order with no fulfillments", async () => {
    const out = await call(createDraftTools(byLabel("unfulfilled"), OPTS), "getTrackingHistory");
    expect(out).toEqual({ fulfillments: [] });
  });
});

describe("allow-lists", () => {
  const allowed = {
    getOrderDetails: new Set([
      "orderNumber", "customerFirstName", "fulfillmentStatus", "financialStatus", "cancelledAt", "deliveredAt",
      "lineItems", "title", "quantity", "fulfilledQuantity", "refundedQuantity", "unfulfilledQuantity",
      "orderTotal", "totalRefunded", "refunds", "createdAt", "amount", "currencyCode",
    ]),
    getTrackingHistory: new Set([
      "fulfillments", "carrier", "trackingUrl", "estimatedDelivery", "events", "status", "dateTime", "message",
    ]),
  };

  function keysOf(value: unknown, into = new Set<string>()): Set<string> {
    if (Array.isArray(value)) value.forEach((v) => keysOf(v, into));
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value)) {
        into.add(k);
        keysOf(v, into);
      }
    }
    return into;
  }

  describe.each(states)("order that is $label", ({ expected }) => {
    // A snapshot polluted with the data that must never reach the model.
    const polluted = { ...expected, tags: ["seed:x"], test: true, phone: "+15550100" } as Snapshot;

    it.each(["getOrderDetails", "getTrackingHistory"] as const)("%s exposes only allow-listed keys", async (name) => {
      const out = await call(createDraftTools(polluted, OPTS), name);
      expect([...keysOf(out)].filter((k) => !allowed[name].has(k))).toEqual([]);
    });

    it.each(["getOrderDetails", "getTrackingHistory"] as const)("%s never exposes the address, tags or test flag", async (name) => {
      const text = JSON.stringify(await call(createDraftTools(polluted, OPTS), name));
      const address = expected.shippingAddress;
      for (const secret of ["seed:x", "tags", '"test"', "+15550100", address?.address1, address?.city, address?.lastName]) {
        if (secret) expect(text).not.toContain(secret);
      }
    });

    it.each(["getOrderDetails", "getTrackingHistory"] as const)("%s gives identical output for identical input", async (name) => {
      expect(await call(createDraftTools(expected, OPTS), name)).toEqual(
        await call(createDraftTools(structuredClone(expected), OPTS), name),
      );
    });
  });
});

describe("formatInZone", () => {
  it.each([
    ["2026-03-08T06:59:00Z", "2026-03-08 01:59 -05:00"], // last minute before spring forward
    ["2026-03-08T07:00:00Z", "2026-03-08 03:00 -04:00"], // clocks jump 02:00 -> 03:00
    ["2026-11-01T05:30:00Z", "2026-11-01 01:30 -04:00"], // first 01:30 on fall back day
    ["2026-11-01T06:30:00Z", "2026-11-01 01:30 -05:00"], // second 01:30, an hour later
    ["2026-12-14T00:03:44Z", "2026-12-13 19:03 -05:00"],
  ])("renders %s in America/New_York as %s", (iso, expected) => {
    expect(formatInZone(iso, "America/New_York")).toBe(expected);
  });

  it("renders a zone with a half-hour offset", () => {
    expect(formatInZone("2026-12-14T00:03:44Z", "Asia/Kolkata")).toBe("2026-12-14 05:33 +05:30");
  });

  it("renders UTC with a zero offset", () => {
    expect(formatInZone("2026-12-14T00:03:44Z", "UTC")).toBe("2026-12-14 00:03 +00:00");
  });
});
