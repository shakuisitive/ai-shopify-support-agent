import { tool } from "ai";
import { z } from "zod";
import type { Snapshot } from "./snapshot";

/**
 * Read-only Draft tools bound to one verified order. They read the Snapshot
 * passed in and make no Shopify call. Without a Snapshot nothing is registered.
 */
export function createDraftTools(snapshot: Snapshot | null) {
  if (!snapshot) return {};
  return {
    getOrderDetails: tool({
      description: "Read the verified order: number, items and quantities, customer first name, totals.",
      inputSchema: z.object({}),
      execute: async () => ({
        orderNumber: snapshot.name,
        customerFirstName: snapshot.customerFirstName,
        lineItems: snapshot.lineItems.map((l) => ({ title: l.title, quantity: l.quantity })),
        orderTotal: snapshot.totals.orderTotal,
        totalRefunded: snapshot.totals.totalRefunded,
      }),
    }),
  };
}
