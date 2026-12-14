import { z } from "zod";

const money = z.object({ amount: z.string(), currencyCode: z.string() });

/**
 * Minimal record of the order facts a Run uses. Money stays as decimal strings.
 * Never holds tags, the test flag, phone numbers, payment details or the
 * billing address.
 */
export const snapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orderId: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  customerFirstName: z.string().nullable(),
  processedAt: z.string(),
  currency: z.string(),
  lineItems: z.array(z.strictObject({ id: z.string(), title: z.string(), quantity: z.number().int() })),
  totals: z.strictObject({ orderTotal: money, totalRefunded: money }),
});

export type Snapshot = z.infer<typeof snapshotSchema>;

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
}
