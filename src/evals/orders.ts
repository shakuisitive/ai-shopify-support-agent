/**
 * Shared orders definition: the orders the fake store serves and the seed writes to the dev store.
 * Same import path, one copy only.
 */
import { z } from "zod";
import { address, fulfillment, money } from "../store/snapshot";

/** Wall-clock time of day, `HH:mm` or `HH:mm:ss`. */
const timeOfDay = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/);

/**
 * A moment as whole calendar days before the fake store's fixed `now`, counted in the store timezone.
 * The time of day is that of `now` unless `time` (`HH:mm` or `HH:mm:ss`, store timezone) is given.
 */
const dayOffset = z.strictObject({
  daysAgo: z.number().int().nonnegative(),
  time: timeOfDay.optional(),
});

const sharedFulfillment = fulfillment.omit({ createdAt: true, deliveredAt: true, events: true }).extend({
  created: dayOffset,
  delivered: dayOffset.nullable().optional(),
  events: z.array(z.strictObject({ status: z.string(), at: dayOffset, message: z.string().nullable() })),
});

const sharedRefund = z.strictObject({ id: z.string(), at: dayOffset, amount: money, note: z.string().nullable() });

const orderFields = z.strictObject({
  id: z.string(),
  name: z.string(),
  customerFirstName: z.string(),
  /** Calendar days before the fake store's `now`, in the store timezone. */
  processedDaysAgo: z.number().int().nonnegative(),
  /** Wall-clock time of `processedAt`, store timezone. Defaults to the time of `now`. */
  processedTime: timeOfDay.optional(),
  currency: z.string(),
  /** Fulfilled, refunded and unfulfilled counts default to none, none and the whole quantity. */
  lineItems: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      quantity: z.number().int(),
      fulfilledQuantity: z.number().int().optional(),
      refundedQuantity: z.number().int().optional(),
      unfulfilledQuantity: z.number().int().optional(),
      /** Price of one unit, as a decimal string. Needed only to preview a refund. Defaults to an even share of the total. */
      unitPrice: z.string().optional(),
    }),
  ),
  total: z.string(),
  totalRefunded: z.string(),
  /** Statuses use Shopify's values. Defaults: UNFULFILLED, PAID, NO_RETURN. */
  fulfillmentStatus: z.string().optional(),
  financialStatus: z.string().nullable().optional(),
  returnStatus: z.string().optional(),
  cancelledAt: z.string().nullable().optional(),
  cancelReason: z.string().nullable().optional(),
  refunds: z.array(sharedRefund).optional(),
  shippingAddress: address.nullable().optional(),
  fulfillments: z.array(sharedFulfillment).optional(),
});

/**
 * One order. A demo customer's order names the customer by `emailTag` only, so no real address is
 * ever committed; each place that needs an address resolves the tag itself. An order that exists only
 * in tests or recorded fixtures gives its `email` outright. Exactly one of the two.
 */
export const sharedOrderSchema = z.xor([
  orderFields.extend({ emailTag: z.string().regex(/^[a-z0-9-]+$/), email: z.never().optional() }),
  orderFields.extend({ email: z.string().min(1), emailTag: z.never().optional() }),
]);

export type DayOffset = z.infer<typeof dayOffset>;
export type SharedFulfillment = z.infer<typeof sharedFulfillment>;
export type SharedRefund = z.infer<typeof sharedRefund>;
export type SharedOrder = z.infer<typeof sharedOrderSchema>;
/** An order that gives its email outright: a test-only or fixture-only order, or a resolved one. */
export type EmailedOrder = Extract<SharedOrder, { email: string }>;

/** The stand-in address evals and the fake store use for a demo customer's tag. */
export function evalEmailForTag(tag: string): string {
  return `shopper+${tag}@example.test`;
}

/** An order's customer address as evals and the fake store see it. */
export function evalEmailOf(order: SharedOrder): string {
  return order.emailTag !== undefined ? evalEmailForTag(order.emailTag) : order.email;
}

export const sharedOrders: SharedOrder[] = z.array(sharedOrderSchema).parse([]);
