/**
 * Shared orders definition. PLACEHOLDER: the Evals and backtest module fills
 * this in. Same import path, one copy only.
 */
import type { SnapshotAddress, SnapshotFulfillment, SnapshotRefund } from "../store/snapshot";

/**
 * A moment as whole calendar days before the fake store's fixed `now`, counted in the store timezone.
 * The time of day is that of `now` unless `time` (`HH:mm` or `HH:mm:ss`, store timezone) is given.
 */
export interface DayOffset {
  daysAgo: number;
  time?: string;
}

export type SharedFulfillment = Omit<SnapshotFulfillment, "createdAt" | "deliveredAt" | "events"> & {
  created: DayOffset;
  delivered?: DayOffset | null;
  events: { status: string; at: DayOffset; message: string | null }[];
};

export type SharedRefund = Omit<SnapshotRefund, "createdAt"> & { at: DayOffset };

export interface SharedOrder {
  id: string;
  name: string;
  email: string;
  customerFirstName: string;
  /** Calendar days before the fake store's `now`, in the store timezone. */
  processedDaysAgo: number;
  /** Wall-clock time of `processedAt` (`HH:mm`), store timezone. Defaults to the time of `now`. */
  processedTime?: string;
  currency: string;
  /** Fulfilled, refunded and unfulfilled counts default to none, none and the whole quantity. */
  lineItems: {
    id: string;
    title: string;
    quantity: number;
    fulfilledQuantity?: number;
    refundedQuantity?: number;
    unfulfilledQuantity?: number;
    /** Price of one unit, as a decimal string. Needed only to preview a refund. Defaults to an even share of the total. */
    unitPrice?: string;
  }[];
  total: string;
  totalRefunded: string;
  /** Statuses use Shopify's values. Defaults: UNFULFILLED, PAID, NO_RETURN. */
  fulfillmentStatus?: string;
  financialStatus?: string | null;
  returnStatus?: string;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  refunds?: SharedRefund[];
  shippingAddress?: SnapshotAddress | null;
  fulfillments?: SharedFulfillment[];
}

export const sharedOrders: SharedOrder[] = [
  {
    id: "gid://shopify/Order/1001",
    name: "#1001",
    email: "alex.example@example.com",
    customerFirstName: "Alex",
    processedDaysAgo: 5,
    currency: "USD",
    lineItems: [{ id: "gid://shopify/LineItem/1", title: "Canvas Tote", quantity: 1 }],
    total: "24.0",
    totalRefunded: "0.0",
  },
  {
    id: "gid://shopify/Order/1002",
    name: "#1002",
    email: "sam.example@example.com",
    customerFirstName: "Sam",
    processedDaysAgo: 20,
    currency: "USD",
    lineItems: [{ id: "gid://shopify/LineItem/2", title: "Ceramic Mug", quantity: 2 }],
    total: "36.0",
    totalRefunded: "0.0",
  },
];
