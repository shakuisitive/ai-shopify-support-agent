import { isInsideRefundWindow } from "../agent/dates";
import { deliveryDate } from "../agent/route";
import type { WithdrawalReason } from "../db/schema";
import type { ActionKind } from "../store/actions";
import { compareSnapshots, type SnapshotChange } from "../store/compare-snapshots";
import type { PolicyConfig } from "../store/policy/config";
import type { Snapshot, SnapshotFulfillment } from "../store/snapshot";

/** What can make an approved plan stale: a compared order fact, the refund window, or a fulfillment's tracking. */
export type ChangedField = SnapshotChange | "refundWindow" | "fulfillmentDisplayStatus" | "latestTrackingEvent";

export interface FreshnessInput {
  /** The order as the Run saw it. */
  snapshot: Snapshot;
  /** The order as it is now. */
  current: Snapshot;
  actions: readonly { kind: ActionKind }[];
  /** The Run's Draft answered `order_status`, so its reply speaks to tracking. */
  answersOrderStatus: boolean;
  now: Date;
  timeZone: string;
  policyConfig: Pick<PolicyConfig, "refundWindowDays">;
}

export type Freshness =
  | { fresh: true }
  | { fresh: false; changedFields: ChangedField[]; withdrawnBecause: Extract<WithdrawalReason, "order_changed" | "refund_window_closed"> };

/**
 * Whether a plan approved on `snapshot` may still run on the order as it is now. Pure.
 *
 * Stale when any fact `compareSnapshots` compares changed; when the plan refunds and the latest
 * delivery is now outside the refund window on the store's calendar (an order with no delivery
 * date has nothing to count from, so its window isn't re-checked); and, for a reply that answered
 * order status, when any fulfillment's display status or latest tracking event changed (one added
 * or gone counts too). The reason is the order changing whenever it did, the window closing only
 * when that is all that changed. The changed fields come in a fixed order.
 */
export function freshness(input: FreshnessInput): Freshness {
  const { snapshot, current } = input;
  const changedFields: ChangedField[] = [...compareSnapshots(snapshot, current)];
  if (input.answersOrderStatus) changedFields.push(...trackingChanges(snapshot.fulfillments, current.fulfillments));
  const windowClosed = input.actions.some((a) => a.kind === "refund_order") && refundWindowClosed(input);
  if (windowClosed) changedFields.push("refundWindow");

  if (changedFields.length === 0) return { fresh: true };
  const onlyWindow = windowClosed && changedFields.length === 1;
  return { fresh: false, changedFields, withdrawnBecause: onlyWindow ? "refund_window_closed" : "order_changed" };
}

function refundWindowClosed(input: FreshnessInput): boolean {
  const shipped = input.current.fulfillments.filter((f) => f.status === "SUCCESS");
  const deliveredAts = shipped.flatMap((f) => deliveryDate(f) ?? []);
  if (deliveredAts.length === 0) return false;
  return !isInsideRefundWindow(deliveredAts, input.now, input.timeZone, input.policyConfig.refundWindowDays.value);
}

/** The newest tracking event's status and time, or null when it has none. */
function latestEvent(f: SnapshotFulfillment | undefined): string | null {
  const latest = f?.events.reduce<SnapshotFulfillment["events"][number] | null>(
    (best, e) => (best === null || Date.parse(e.happenedAt) > Date.parse(best.happenedAt) ? e : best),
    null,
  );
  return latest ? `${latest.status}@${Date.parse(latest.happenedAt)}` : null;
}

/** Tracking differences across both lists of fulfillments, matched by id. */
function trackingChanges(before: readonly SnapshotFulfillment[], after: readonly SnapshotFulfillment[]): ChangedField[] {
  const ids = new Set([...before, ...after].map((f) => f.id));
  const byId = (list: readonly SnapshotFulfillment[], id: string) => list.find((f) => f.id === id);
  let displayStatus = false;
  let event = false;
  for (const id of ids) {
    const [old, now] = [byId(before, id), byId(after, id)];
    if (old === undefined || now === undefined || old.displayStatus !== now.displayStatus) displayStatus = true;
    if (latestEvent(old) !== latestEvent(now)) event = true;
  }
  return [...(displayStatus ? (["fulfillmentDisplayStatus"] as const) : []), ...(event ? (["latestTrackingEvent"] as const) : [])];
}
