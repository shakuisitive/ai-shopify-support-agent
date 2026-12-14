import { describe, expect, it } from "vitest";
import { createDraftTools } from "./draft-tools";
import type { Snapshot } from "./snapshot";

const snapshot: Snapshot = {
  schemaVersion: 1,
  orderId: "gid://shopify/Order/1",
  name: "#5901",
  email: "ana.example@example.com",
  customerFirstName: "Ana",
  processedAt: "2026-12-14T00:03:44Z",
  currency: "PKR",
  lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 2 }],
  totals: {
    orderTotal: { amount: "61.0", currencyCode: "PKR" },
    totalRefunded: { amount: "0.0", currencyCode: "PKR" },
  },
};

async function run(tools: ReturnType<typeof createDraftTools>) {
  const t = tools.getOrderDetails;
  if (!t?.execute) throw new Error("getOrderDetails missing");
  return t.execute({}, { toolCallId: "1", messages: [] } as never);
}

describe("createDraftTools", () => {
  it("registers nothing without a verified order", () => {
    expect(Object.keys(createDraftTools(null))).toEqual([]);
  });

  it("registers getOrderDetails with a snapshot", () => {
    expect(Object.keys(createDraftTools(snapshot))).toEqual(["getOrderDetails"]);
  });

  it("returns an explicit allow-list", async () => {
    const out = await run(createDraftTools(snapshot));
    expect(out).toEqual({
      orderNumber: "#5901",
      customerFirstName: "Ana",
      lineItems: [{ title: "Canvas Tote", quantity: 2 }],
      orderTotal: { amount: "61.0", currencyCode: "PKR" },
      totalRefunded: { amount: "0.0", currencyCode: "PKR" },
    });
  });

  it("is deterministic and ignores extra snapshot keys", async () => {
    const polluted = { ...snapshot, tags: ["x"], test: true } as Snapshot;
    expect(await run(createDraftTools(polluted))).toEqual(await run(createDraftTools(snapshot)));
  });
});
