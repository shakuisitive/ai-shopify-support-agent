import type { Snapshot } from "./snapshot";

export type SnapshotChange =
  | "fulfillmentStatus"
  | "cancelled"
  | "refundedTotal"
  | "shippingAddress"
  | "financialStatus"
  | "returnStatus";

/** "18.0" and "18.00" are the same amount. */
function normaliseDecimal(amount: string): string {
  const s = amount.trim();
  if (!s.includes(".")) return s;
  return s.replace(/0+$/, "").replace(/\.$/, "");
}

function sameAddress(a: Snapshot["shippingAddress"], b: Snapshot["shippingAddress"]): boolean {
  if (a === null || b === null) return a === b;
  return (Object.keys(a) as (keyof typeof a)[]).every((k) => a[k] === b[k]);
}

/**
 * Which compared facts differ between two Snapshots of one order. Pure. The
 * result order is fixed, so the same pair always names changes the same way.
 */
export function compareSnapshots(oldSnapshot: Snapshot, newSnapshot: Snapshot): SnapshotChange[] {
  const changed: SnapshotChange[] = [];
  if (oldSnapshot.fulfillmentStatus !== newSnapshot.fulfillmentStatus) changed.push("fulfillmentStatus");
  if ((oldSnapshot.cancelledAt !== null) !== (newSnapshot.cancelledAt !== null)) changed.push("cancelled");
  const oldRefunded = oldSnapshot.totals.totalRefunded;
  const newRefunded = newSnapshot.totals.totalRefunded;
  if (
    normaliseDecimal(oldRefunded.amount) !== normaliseDecimal(newRefunded.amount) ||
    oldRefunded.currencyCode !== newRefunded.currencyCode
  ) {
    changed.push("refundedTotal");
  }
  if (!sameAddress(oldSnapshot.shippingAddress, newSnapshot.shippingAddress)) changed.push("shippingAddress");
  if (oldSnapshot.financialStatus !== newSnapshot.financialStatus) changed.push("financialStatus");
  if (oldSnapshot.returnStatus !== newSnapshot.returnStatus) changed.push("returnStatus");
  return changed;
}
