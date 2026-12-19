import { describe, expect, it } from "vitest";
import type { EmailedOrder, SharedOrder } from "../evals/orders";
import { StoreError } from "../store/errors";
import { createFakeStore } from "../store/fake";
import { policyConfig } from "../store/policy/config";
import type { Store } from "../store/snapshot";
import { agentConfig } from "./config";
import type { Intent } from "./result";
import { verifyOrder, type VerifyInput } from "./verify";

const ZONE = "America/New_York";
const NOW = new Date("2026-12-14T15:00:00Z");
const SENDER = "dana.example@example.com";

const order = (n: number, over: Partial<EmailedOrder> = {}): EmailedOrder => ({
  id: `gid://shopify/Order/${n}`,
  name: `#${n}`,
  email: SENDER,
  customerFirstName: "Dana",
  processedDaysAgo: 3,
  currency: "USD",
  lineItems: [{ id: `gid://shopify/LineItem/${n}`, title: "Canvas Tote", quantity: 1 }],
  total: "24.0",
  totalRefunded: "0.0",
  ...over,
});

/** The fake store with the placeholder orders plus these. */
const storeWith = (...extraOrders: SharedOrder[]) => createFakeStore({ now: NOW, timeZone: ZONE, extraOrders });

const run = (store: Store, over: Partial<VerifyInput> = {}) =>
  verifyOrder(
    { senderEmail: SENDER, orderNumbers: [], intents: ["order_status"], ...over },
    { store, now: NOW, timeZone: ZONE, config: agentConfig, policyConfig },
  );

describe("verifyOrder: a named order", () => {
  it("verifies the sender's order and builds its Snapshot with the policy refund window", async () => {
    const out = await run(storeWith(order(9001)), { orderNumbers: ["#9001"] });
    expect(out.kind).toBe("verified");
    if (out.kind !== "verified") return;
    expect(out.snapshot.orderId).toBe("gid://shopify/Order/9001");
    expect(out.refundWindowDays).toBe(30);
  });

  it("passes only the normalised order number to the lookup, never other text", async () => {
    const real = storeWith(order(9001));
    const seen: string[] = [];
    const store: Store = {
      ...real,
      findOrdersByNumber: (raw) => (seen.push(raw), real.findOrdersByNumber(raw)),
      findOrdersByEmail: () => {
        throw new Error("must not look up by email when an order is named");
      },
    };
    await run(store, { orderNumbers: ["order number 9001"] });
    expect(seen).toEqual(["#9001"]);
  });

  it("matches the owner's email after trimming and lowercasing", async () => {
    const out = await run(storeWith(order(9001, { email: "Dana.Example@Example.com" })), {
      senderEmail: `  ${SENDER.toUpperCase()} `,
      orderNumbers: ["9001"],
    });
    expect(out.kind).toBe("verified");
  });

  it("does not treat a +tag address as the same owner", async () => {
    const out = await run(storeWith(order(9001, { email: "dana.example+shop@example.com" })), { orderNumbers: ["#9001"] });
    expect(out.kind).toBe("email_mismatch");
  });

  it("gives email_mismatch with no Snapshot and only the policy tool for an order under another email", async () => {
    const out = await run(storeWith(order(9001, { email: "someone.else@example.com" })), { orderNumbers: ["#9001"] });
    expect(out).toEqual({ kind: "email_mismatch", snapshot: null, draftTools: ["getPolicySection"] });
  });

  it("never builds a Snapshot for another customer's order", async () => {
    const real = storeWith(order(9001, { email: "someone.else@example.com" }));
    let built = 0;
    const store: Store = { ...real, buildSnapshot: (id) => (built++, real.buildSnapshot(id)) };
    await run(store, { orderNumbers: ["#9001"] });
    expect(built).toBe(0);
  });

  it("asks for the order number when the number does not exist", async () => {
    expect(await run(storeWith(), { orderNumbers: ["#7777"] })).toEqual({ kind: "ask_order_number" });
  });

  it("does not fall back to the email when a named number does not exist", async () => {
    const out = await run(storeWith(order(9001)), { orderNumbers: ["#7777"] });
    expect(out).toEqual({ kind: "ask_order_number" });
  });

  it("treats text with no usable number as no number named", async () => {
    const out = await run(storeWith(order(9001)), { orderNumbers: ["my tote order"] });
    expect(out.kind).toBe("verified");
  });

  it("gives ambiguous_order when more than one order is named", async () => {
    const out = await run(storeWith(order(9001), order(9002)), { orderNumbers: ["#9001", "#9002"] });
    expect(out).toEqual({ kind: "ambiguous_order", snapshot: null });
  });

  it("gives ambiguous_order when one name matches more than one order", async () => {
    const twin = order(9001, { id: "gid://shopify/Order/9901" });
    const out = await run(storeWith(order(9001), twin), { orderNumbers: ["#9001"] });
    expect(out).toEqual({ kind: "ambiguous_order", snapshot: null });
  });

  it("counts the same order named twice, in different spellings, as one", async () => {
    const out = await run(storeWith(order(9001)), { orderNumbers: ["#9001", "order 9001"] });
    expect(out.kind).toBe("verified");
  });
});

describe("verifyOrder: the 60-day rule", () => {
  it.each([
    { days: 59, kind: "verified" },
    { days: 60, kind: "verified" },
    { days: 61, kind: "ask_order_number" },
  ])("an order processed $days days ago gives $kind", async ({ days, kind }) => {
    const out = await run(storeWith(order(9001, { processedDaysAgo: days })), { orderNumbers: ["#9001"] });
    expect(out.kind).toBe(kind);
  });

  it("reveals nothing about an old order: the outcome is identical to a missing one", async () => {
    const old = await run(storeWith(order(9001, { processedDaysAgo: 61 })), { orderNumbers: ["#9001"] });
    const missing = await run(storeWith(), { orderNumbers: ["#9001"] });
    expect(old).toEqual(missing);
  });

  it("answers an old order under another email as if it did not exist, not as a mismatch", async () => {
    const out = await run(storeWith(order(9001, { processedDaysAgo: 61, email: "someone.else@example.com" })), {
      orderNumbers: ["#9001"],
    });
    expect(out).toEqual({ kind: "ask_order_number" });
  });

  it("counts calendar days in the store timezone across a DST change", async () => {
    // 2026-11-02 is 60 calendar days after 2026-09-03 and 61 after 2026-09-02; clocks changed on 2026-11-01.
    const now = new Date("2026-11-02T17:00:00Z");
    const store = createFakeStore({
      now,
      timeZone: ZONE,
      extraOrders: [order(9001, { processedDaysAgo: 60 }), order(9002, { processedDaysAgo: 61 })],
    });
    const verify = (n: string) =>
      verifyOrder(
        { senderEmail: SENDER, orderNumbers: [n], intents: ["order_status"] },
        { store, now, timeZone: ZONE, config: agentConfig, policyConfig },
      );
    expect((await verify("#9001")).kind).toBe("verified");
    expect((await verify("#9002")).kind).toBe("ask_order_number");
  });
});

describe("verifyOrder: no order named", () => {
  it("uses the one order found by the sender's email", async () => {
    const out = await run(storeWith(order(9001)));
    expect(out.kind === "verified" && out.snapshot.name).toBe("#9001");
  });

  it("asks for the order number when the email matches nothing", async () => {
    expect(await run(storeWith(), { senderEmail: "nobody@example.com" })).toEqual({ kind: "ask_order_number" });
  });

  it.each([
    { days: 59, kind: "verified" },
    { days: 60, kind: "verified" },
    { days: 61, kind: "ask_order_number" },
  ])("an email-matched order processed $days days ago gives $kind", async ({ days, kind }) => {
    const out = await run(storeWith(order(9001, { processedDaysAgo: days })));
    expect(out.kind).toBe(kind);
  });

  it("uses the one recent order when an older one also matches", async () => {
    const out = await run(storeWith(order(9001, { processedDaysAgo: 80 }), order(9002, { processedDaysAgo: 10 })));
    expect(out.kind === "verified" && out.snapshot.name).toBe("#9002");
  });

  describe("with several recent orders", () => {
    const several = () => storeWith(order(9001, { processedDaysAgo: 20 }), order(9002, { processedDaysAgo: 2 }), order(9003, { processedDaysAgo: 9 }));

    it("uses the newest for order_status", async () => {
      const out = await run(several(), { intents: ["order_status"] });
      expect(out.kind === "verified" && out.snapshot.name).toBe("#9002");
    });

    it("uses the newest for order_status together with a policy_question", async () => {
      const out = await run(several(), { intents: ["order_status", "policy_question"] });
      expect(out.kind === "verified" && out.snapshot.name).toBe("#9002");
    });

    it.each<Intent>(["cancel_order", "refund_request", "address_change"])("gives ambiguous_order for %s", async (intent) => {
      expect(await run(several(), { intents: [intent] })).toEqual({ kind: "ambiguous_order", snapshot: null });
    });
  });
});

describe("verifyOrder: store failures", () => {
  it.each(["unreachable", "unclear"] as const)("a %s read gives a retryable store_unavailable", async (kind) => {
    const real = storeWith(order(9001));
    const store: Store = {
      ...real,
      findOrdersByNumber: async () => {
        throw new StoreError({ kind, message: "boom" });
      },
    };
    expect(await run(store, { orderNumbers: ["#9001"] })).toEqual({ kind: "store_unavailable", retryable: true });
  });

  it("a failed email lookup and a failed Snapshot build also give store_unavailable", async () => {
    const byEmail = createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001)], unreachable: { findOrdersByEmail: true } });
    expect(await run(byEmail)).toEqual({ kind: "store_unavailable", retryable: true });
    const bySnapshot = createFakeStore({ now: NOW, timeZone: ZONE, extraOrders: [order(9001)], unreachable: { buildSnapshot: true } });
    expect(await run(bySnapshot, { orderNumbers: ["#9001"] })).toEqual({ kind: "store_unavailable", retryable: true });
  });

  it("does not swallow other errors", async () => {
    const real = storeWith(order(9001));
    const store: Store = {
      ...real,
      findOrdersByNumber: async () => {
        throw new StoreError({ kind: "auth", message: "bad token" });
      },
    };
    await expect(run(store, { orderNumbers: ["#9001"] })).rejects.toBeInstanceOf(StoreError);
  });
});

describe("verifyOrder: several numbers in one extracted string", () => {
  it("counts \"5001 and 5002\" as two orders and gives ambiguous_order", async () => {
    const out = await run(storeWith(order(5001), order(5002)), { orderNumbers: ["5001 and 5002"] });
    expect(out).toEqual({ kind: "ambiguous_order", snapshot: null });
  });

  it("splits a string before the lookup, so no lookup ever sees the whole string", async () => {
    const real = storeWith(order(5001), order(5002));
    const seen: string[] = [];
    const store: Store = { ...real, findOrdersByNumber: (raw) => (seen.push(raw), real.findOrdersByNumber(raw)) };
    await run(store, { orderNumbers: ["#5001, #5002"] });
    expect(seen.every((s) => /^#\d+$/.test(s))).toBe(true);
  });

  it("counts a number repeated inside one string as one order", async () => {
    const out = await run(storeWith(order(5001)), { orderNumbers: ["5001 or #5001"] });
    expect(out.kind).toBe("verified");
  });

  it("combines numbers across entries and strings", async () => {
    const out = await run(storeWith(order(5001), order(5002)), { orderNumbers: ["#5001", "5002"] });
    expect(out.kind).toBe("ambiguous_order");
  });
});

describe("verifyOrder: Tickets that only ask about the Store policy", () => {
  const skipped = { kind: "no_order_needed", snapshot: null, draftTools: ["getPolicySection"] };

  /** A store that fails the test if anything reads from it. */
  const untouchedStore = (): Store => {
    const fail = () => {
      throw new Error("the store must not be read");
    };
    return { findOrdersByNumber: fail, findOrdersByEmail: fail, buildSnapshot: fail, previewRefund: fail };
  };
  const several = () =>
    storeWith(order(9001, { processedDaysAgo: 20 }), order(9002, { processedDaysAgo: 2 }), order(9003, { processedDaysAgo: 9 }));

  it.each<{ intents: Intent[] }>([
    { intents: ["policy_question"] },
    { intents: ["other"] },
    { intents: ["policy_question", "other"] },
  ])("skips verification for $intents with no order number, without reading the store", async ({ intents }) => {
    expect(await run(untouchedStore(), { intents })).toEqual(skipped);
  });

  it("skips verification for a sender with several recent orders: no ambiguous_order, no Snapshot", async () => {
    expect(await run(several(), { intents: ["policy_question"] })).toEqual(skipped);
  });

  it("skips verification when the extracted text holds no usable order number", async () => {
    expect(await run(untouchedStore(), { intents: ["policy_question"], orderNumbers: ["my tote"] })).toEqual(skipped);
  });

  it("verifies a named order as normal when the Intent is a policy question", async () => {
    const out = await run(several(), { intents: ["policy_question"], orderNumbers: ["#9001"] });
    expect(out.kind === "verified" && out.snapshot.name).toBe("#9001");
  });

  it("still reports email_mismatch for a named order under another email", async () => {
    const out = await run(storeWith(order(9001, { email: "someone.else@example.com" })), {
      intents: ["policy_question"],
      orderNumbers: ["#9001"],
    });
    expect(out.kind).toBe("email_mismatch");
  });

  it("does not skip when an order-related Intent is present", async () => {
    expect(await run(several(), { intents: ["policy_question", "order_status"] })).toMatchObject({ kind: "verified" });
  });
});

describe("verifyOrder: throttled reads", () => {
  it("give a retryable store_unavailable", async () => {
    const real = storeWith(order(9001));
    const store: Store = {
      ...real,
      findOrdersByNumber: async () => {
        throw new StoreError({ kind: "throttled", retryAfterMs: 1000 });
      },
    };
    expect(await run(store, { orderNumbers: ["#9001"] })).toEqual({ kind: "store_unavailable", retryable: true });
  });
});
