import type { ActionPayload, ShippingAddressInput } from "./actions";
import type { SnapshotAddress } from "./snapshot";

export type UpdateShippingAddressPayload = ActionPayload<{
  input: { id: string; shippingAddress: ShippingAddressInput };
}>;

/**
 * What the executor calls to run stored Action payloads and to reconcile them.
 * Sends payloads unchanged. Holds no state machine and never retries (ADR 0005).
 * Failures throw StoreError: `unclear`, `throttled`, `unreachable`, `user_error`.
 */
export interface StoreWrites {
  /** Sends the stored `orderUpdate` variables as they are. */
  updateShippingAddress(payload: UpdateShippingAddressPayload): Promise<void>;
  /** Reconcile read. Throws `not_found` for an unknown order. Null when the order has no address. */
  readShippingAddress(orderId: string): Promise<SnapshotAddress | null>;
}
