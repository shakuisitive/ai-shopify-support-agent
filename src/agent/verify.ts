import { isOrderOlderThanLookupWindow } from "./dates";
import type { AgentConfig } from "./config";
import { MUTATING_INTENTS, type Intent } from "./result";
import { normaliseEmail } from "../store/email-match";
import { StoreError } from "../store/errors";
import { normaliseOrderNumber } from "../store/order-number";
import type { PolicyConfig } from "../store/policy/config";
import type { OrderRef, Snapshot, Store } from "../store/snapshot";

export interface VerifyInput {
  senderEmail: string;
  /** The order-number strings Classify extracted, as the customer wrote them. Never the email body. */
  orderNumbers: readonly string[];
  intents: readonly Intent[];
}

export interface VerifyDeps {
  store: Pick<Store, "findOrdersByNumber" | "findOrdersByEmail" | "buildSnapshot">;
  now: Date;
  timeZone: string;
  config: Pick<AgentConfig, "orderLookupWindowDays">;
  policyConfig: Pick<PolicyConfig, "refundWindowDays">;
}

/**
 * What the verify step found. Only `verified` carries a Snapshot. `ask_order_number` is one outcome
 * for "no number", "no such order" and "too old", so the reply reveals nothing about which it was.
 */
export type VerifyOutcome =
  | { kind: "verified"; snapshot: Snapshot; refundWindowDays: number }
  | { kind: "ask_order_number" }
  | { kind: "ambiguous_order"; snapshot: null }
  /** The order exists under another email. A later Draft may read the Store policy only. */
  | { kind: "email_mismatch"; snapshot: null; draftTools: ["getPolicySection"] }
  | { kind: "store_unavailable"; retryable: true };

const ASK: VerifyOutcome = { kind: "ask_order_number" };
const AMBIGUOUS: VerifyOutcome = { kind: "ambiguous_order", snapshot: null };

/**
 * Turns a classification into a verified order or the reason there is none. Reads only the Store and
 * the injected clock. A `StoreError` of kind `unreachable` or `unclear` becomes a retryable
 * `store_unavailable`; any other error is thrown.
 */
export async function verifyOrder(input: VerifyInput, deps: VerifyDeps): Promise<VerifyOutcome> {
  try {
    return await resolveOrder(input, deps);
  } catch (error) {
    if (error instanceof StoreError && (error.detail.kind === "unreachable" || error.detail.kind === "unclear")) {
      return { kind: "store_unavailable", retryable: true };
    }
    throw error;
  }
}

async function resolveOrder(input: VerifyInput, deps: VerifyDeps): Promise<VerifyOutcome> {
  const named = [...new Set(input.orderNumbers.map(normaliseOrderNumber).filter((n): n is string => n !== null))];
  if (named.length > 1) return AMBIGUOUS;

  const tooOld = (ref: OrderRef) =>
    isOrderOlderThanLookupWindow(ref.processedAt, deps.now, deps.timeZone, deps.config.orderLookupWindowDays);

  let chosen: OrderRef;
  if (named.length === 1) {
    const found = await deps.store.findOrdersByNumber(named[0]!);
    if (found.length > 1) return AMBIGUOUS;
    const ref = found[0];
    // Checked before ownership so an old order under another email reads like a missing one.
    if (!ref || tooOld(ref)) return ASK;
    if (ref.email === null || normaliseEmail(ref.email) !== normaliseEmail(input.senderEmail)) {
      return { kind: "email_mismatch", snapshot: null, draftTools: ["getPolicySection"] };
    }
    chosen = ref;
  } else {
    // The store already keeps exact owner matches, newest first.
    const recent = (await deps.store.findOrdersByEmail(input.senderEmail)).filter((ref) => !tooOld(ref));
    if (recent.length === 0) return ASK;
    // Several orders: the newest answers an order-status question (read-only Intents may sit beside it).
    // For anything else the customer must say which order.
    const changesOrder = input.intents.some((i) => (MUTATING_INTENTS as readonly Intent[]).includes(i));
    const newestIsEnough = input.intents.includes("order_status") && !changesOrder;
    if (recent.length > 1 && !newestIsEnough) return AMBIGUOUS;
    chosen = recent[0]!;
  }

  const snapshot = await deps.store.buildSnapshot(chosen.id);
  return { kind: "verified", snapshot, refundWindowDays: deps.policyConfig.refundWindowDays.value };
}
