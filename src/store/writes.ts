import type { ActionPayload, CancelOrderVariables, RefundOrderVariables, ShippingAddressInput } from "./actions";
import type { SnapshotAddress, SnapshotRefund } from "./snapshot";

export type UpdateShippingAddressPayload = ActionPayload<{
  input: { id: string; shippingAddress: ShippingAddressInput };
}>;

export type CancelOrderPayload = ActionPayload<CancelOrderVariables>;

export type RefundOrderPayload = ActionPayload<RefundOrderVariables>;

/**
 * What the executor calls to run stored Action payloads and to reconcile them.
 * Sends payloads unchanged. Holds no state machine and never retries (ADR 0005).
 * Failures throw StoreError: `unclear`, `throttled`, `unreachable`, `user_error`.
 */
export interface StoreWrites {
  /**
   * Sends the stored `orderCancel` variables as they are and returns Shopify's job id.
   * The cancel runs as a job: it is not done until `pollJob` says so. Shopify refuses
   * an order with outstanding fulfillments as a `user_error`.
   */
  startCancel(payload: CancelOrderPayload): Promise<string>;
  /** One look at the job. Never waits and never retries: the executor decides when to look again. */
  pollJob(jobId: string): Promise<{ done: boolean }>;
  /** Reconcile read: when the order was cancelled, null if it was not. Throws `not_found` for an unknown order. */
  readCancelState(orderId: string): Promise<{ cancelledAt: string | null }>;
  /** Sends the stored `orderUpdate` variables as they are. */
  updateShippingAddress(payload: UpdateShippingAddressPayload): Promise<void>;
  /**
   * Sends the stored `refundCreate` variables as they are. Shopify remembers the
   * idempotency key for a limited time: a resend with the same key returns the same
   * refund. The same key with a different payload is a `user_error` with no field.
   */
  createRefund(payload: RefundOrderPayload): Promise<{ refundId: string }>;
  /** Reconcile read: the order's refunds whose note carries the Action id. Throws `not_found` for an unknown order. */
  findRefundsByNote(orderId: string, actionId: string): Promise<SnapshotRefund[]>;
  /** Reconcile read. Throws `not_found` for an unknown order. Null when the order has no address. */
  readShippingAddress(orderId: string): Promise<SnapshotAddress | null>;
}
