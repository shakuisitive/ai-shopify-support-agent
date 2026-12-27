import { z } from "zod";

export const money = z.object({ amount: z.string(), currencyCode: z.string() });
const nullableString = z.string().nullable();

export const address = z.strictObject({
  firstName: nullableString,
  lastName: nullableString,
  address1: nullableString,
  address2: nullableString,
  city: nullableString,
  province: nullableString,
  provinceCode: nullableString,
  zip: nullableString,
  country: nullableString,
  countryCode: nullableString,
});

const fulfillmentEvent = z.strictObject({
  status: z.string(),
  happenedAt: z.string(),
  message: nullableString,
});

export const fulfillment = z.strictObject({
  id: z.string(),
  /** When Shopify created the fulfillment. Ages one that has no tracking events yet. */
  createdAt: z.string(),
  status: z.string(),
  displayStatus: nullableString,
  carrier: nullableString,
  trackingNumber: nullableString,
  trackingUrl: nullableString,
  estimatedDeliveryAt: nullableString,
  deliveredAt: nullableString,
  events: z.array(fulfillmentEvent),
});

/**
 * Record of the order facts a Run routes on and the approval card shows.
 * Statuses are stored as Shopify returns them. Money stays as decimal strings.
 * Never holds tags, the test flag, phone numbers, payment details, the billing
 * address, other orders or the read time.
 * Runs store their Snapshot, and it is parsed with this schema on write and on read. So any change
 * to this schema must bump `schemaVersion` and keep reading every earlier version, or stored Runs
 * stop reading back.
 */
export const snapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orderId: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  customerFirstName: z.string().nullable(),
  processedAt: z.string(),
  currency: z.string(),
  fulfillmentStatus: z.string(),
  financialStatus: nullableString,
  returnStatus: z.string(),
  cancelledAt: nullableString,
  cancelReason: nullableString,
  lineItems: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      quantity: z.number().int(),
      fulfilledQuantity: z.number().int(),
      refundedQuantity: z.number().int(),
      unfulfilledQuantity: z.number().int(),
    }),
  ),
  totals: z.strictObject({ orderTotal: money, totalRefunded: money }),
  refunds: z.array(z.strictObject({ id: z.string(), createdAt: z.string(), amount: money, note: nullableString })),
  shippingAddress: address.nullable(),
  fulfillments: z.array(fulfillment),
});

export type Snapshot = z.infer<typeof snapshotSchema>;
export type SnapshotAddress = z.infer<typeof address>;
export type SnapshotFulfillment = z.infer<typeof fulfillment>;
export type SnapshotRefund = Snapshot["refunds"][number];

export type Money = z.infer<typeof money>;

/** Which lines to preview a refund for: each with a quantity, or every refundable line. */
export type RefundLines = { lineItemId: string; quantity: number }[] | "whole_order";

/** Shopify's own suggested refund for some lines. Previewing creates nothing. */
export interface SuggestedRefund {
  /** Total Shopify suggests refunding. */
  amount: Money;
  refundLineItems: { lineItemId: string; title: string; quantity: number }[];
  transactions: { kind: "SUGGESTED_REFUND"; gateway: string; amount: Money; parentId: string }[];
}

export interface OrderRef {
  id: string;
  name: string;
  email: string | null;
  processedAt: string;
}

export interface Store {
  /** Exact-name matches only. Applies no ownership or window rule. */
  findOrdersByNumber(rawText: string): Promise<OrderRef[]>;
  /**
   * Orders whose email equals the input (trimmed, lowercased, `+tags` kept),
   * newest first by `processedAt`, up to a configured limit. Applies no
   * ownership or window rule.
   */
  findOrdersByEmail(email: string): Promise<OrderRef[]>;
  /** Throws StoreError `not_found` for an unknown order. */
  buildSnapshot(orderId: string): Promise<Snapshot>;
  /** Shopify's suggested refund for the lines, or the whole order. Creates nothing. Throws `not_found` for an unknown order. */
  previewRefund(orderId: string, lines: RefundLines): Promise<SuggestedRefund>;
}
