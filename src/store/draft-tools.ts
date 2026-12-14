import { tool } from "ai";
import { z } from "zod";
import type { StorePolicy } from "./policy/loader";
import type { Snapshot } from "./snapshot";
import { formatInZone } from "./time";

export interface DraftToolsOptions {
  /** IANA zone every date-time is rendered in. */
  timeZone: string;
  /** The Store policy `getPolicySection` reads from. */
  policy: StorePolicy;
}

/**
 * Read-only Draft tools bound to one verified order. They read the Snapshot
 * passed in and make no Shopify call. Outputs are explicit allow-lists, never
 * spreads of the Snapshot: no address, tags, test flag or volatile values.
 * Without a Snapshot only `getPolicySection` is registered.
 */
export function createDraftTools(snapshot: Snapshot | null, opts: DraftToolsOptions) {
  const when = (iso: string | null) => (iso === null ? null : formatInZone(iso, opts.timeZone));

  const getPolicySection = tool({
    description: "Read one Policy section of the Store policy by id. Returns { id, title, text }.",
    inputSchema: z.object({ id: z.string() }),
    execute: async ({ id }) => opts.policy.getSection(id) ?? { error: "unknown_section" as const },
  });
  if (!snapshot) return { getPolicySection };

  return {
    getOrderDetails: tool({
      description:
        "Read the verified order: number, status, items with fulfilled and refunded quantities, totals, refunds, delivered date.",
      inputSchema: z.object({}),
      execute: async () => {
        const delivered = snapshot.fulfillments
          .map((f) => f.deliveredAt)
          .filter((d): d is string => d !== null)
          .sort((a, b) => Date.parse(a) - Date.parse(b))
          .at(-1);
        return {
          orderNumber: snapshot.name,
          customerFirstName: snapshot.customerFirstName,
          fulfillmentStatus: snapshot.fulfillmentStatus,
          financialStatus: snapshot.financialStatus,
          cancelledAt: when(snapshot.cancelledAt),
          deliveredAt: when(delivered ?? null),
          lineItems: snapshot.lineItems.map((l) => ({
            title: l.title,
            quantity: l.quantity,
            fulfilledQuantity: l.fulfilledQuantity,
            refundedQuantity: l.refundedQuantity,
            unfulfilledQuantity: l.unfulfilledQuantity,
          })),
          orderTotal: snapshot.totals.orderTotal,
          totalRefunded: snapshot.totals.totalRefunded,
          refunds: snapshot.refunds.map((r) => ({ createdAt: formatInZone(r.createdAt, opts.timeZone), amount: r.amount })),
        };
      },
    }),
    getTrackingHistory: tool({
      description: "Read every fulfillment's tracking events, carrier, tracking URL and estimated delivery.",
      inputSchema: z.object({}),
      execute: async () => ({
        fulfillments: snapshot.fulfillments.map((f) => ({
          carrier: f.carrier,
          trackingUrl: f.trackingUrl,
          estimatedDelivery: when(f.estimatedDeliveryAt),
          events: f.events.map((e) => ({
            status: e.status,
            dateTime: formatInZone(e.happenedAt, opts.timeZone),
            message: e.message,
          })),
        })),
      }),
    }),
    getPolicySection,
  };
}
