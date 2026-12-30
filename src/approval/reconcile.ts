import { eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { tickets } from "../db/schema";
import type { InboxAdapter } from "../inbox/adapter";
import { replyArguments } from "../inbox/send";
import type { Tracing } from "../ledger/tracing";
import { errorName } from "../shared/error-name";
import { StoreError } from "../store/errors";
import type { SnapshotAddress } from "../store/snapshot";
import type { CancelOrderPayload, RefundOrderPayload, StoreWrites, UpdateShippingAddressPayload } from "../store/writes";
import { getAction, moveAction, recordReconcileResult, type Action } from "./actions";
import { replyText, storeSentReply } from "./sent-reply";
import { outcomeOfWriteError } from "./write-errors";

export interface ReconcileDeps {
  db: Db;
  store: Pick<StoreWrites, "readCancelState" | "readShippingAddress" | "createRefund" | "findRefundsByNote">;
  inbox: Pick<InboxAdapter, "listThreadActionIds" | "getSentInternalDate">;
  now: () => Date;
  tracing: Pick<Tracing, "withTrace">;
  /** `INBOX_BODY_MAX_CHARS`, for storing a confirmed reply as a Message. */
  bodyMaxChars: number;
  log: (line: string) => void;
}

/** What reconcile needs when it runs inside another job's trace. */
export type ReconcileCheckDeps = Omit<ReconcileDeps, "tracing">;

/**
 * Reconcile's latest check, kept on the Action as `reconcile_result` for the card. `couldnt_check`
 * means the read itself failed (store or Gmail down): the sweep repeats those. A check that read and
 * found nothing (`not_confirmed`) is not repeated.
 */
export interface ReconcileResult {
  /** ISO time of the check, for "last checked". */
  checkedAt: string;
  outcome: "confirmed" | "not_confirmed" | "couldnt_check";
  /** What was read, in plain words, or why it couldn't be. Shown to the Operator, never logged. */
  read: string;
}

const REFUND_RESENT = "Sent again with the same key, Shopify confirmed the refund";
const REFUND_FOUND = "The order has the refund this Action made";
const REFUND_NOT_FOUND = "The order has no refund from this Action";

/**
 * A stored `read` in plain words. Refund checks once stored Shopify's refund ids in their text; those
 * rows read as the words written today, and any other Shopify id left in a read becomes "a refund",
 * "the order" or "an item".
 */
const SHOPIFY_ID_WORDS: Record<string, string> = { Refund: "a refund", Order: "the order" };

function plainRead(read: string): string {
  if (/^Resent with the same key, Shopify returned refund \S+$/.test(read)) return REFUND_RESENT;
  if (/^The order has refund \S+ with this Action's id in its note$/.test(read)) return REFUND_FOUND;
  if (read === "The order has no refund with this Action's id in its note") return REFUND_NOT_FOUND;
  return read.replace(/gid:\/\/shopify\/(\w+)\/\S+/g, (_, type: string) => SHOPIFY_ID_WORDS[type] ?? "an item");
}

/** A stored `reconcile_result` read back, with its `read` in plain words, or null when it isn't one. */
export function readReconcileResult(value: unknown): ReconcileResult | null {
  if (typeof value !== "object" || value === null) return null;
  const { checkedAt, outcome, read } = value as Record<string, unknown>;
  if (typeof checkedAt !== "string" || typeof read !== "string") return null;
  if (outcome !== "confirmed" && outcome !== "not_confirmed" && outcome !== "couldnt_check") return null;
  return { checkedAt, outcome, read: plainRead(read) };
}

export type ReconcileOutcome =
  | { kind: "unknown_action" }
  /** The Action isn't `unknown` (settled already, or never was): nothing was checked. */
  | { kind: "not_unknown" }
  | { kind: "confirmed" }
  | { kind: "not_confirmed" }
  | { kind: "couldnt_check" };

const RECONCILE = { by: "reconcile" } as const;
const KEY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Checks the outside world for an `unknown` Action, by kind (ADR 0005), and only ever confirms that
 * it happened (`unknown` → `succeeded`, actor `reconcile`); it never decides that it didn't.
 *
 * - Cancel: the order reads cancelled.
 * - Address: the order's shipping address has the payload's location fields (and any recipient field it names).
 * - Refund: within 24 hours of the claim, the stored payload is resent byte for byte with the same
 *   idempotency key, and a refund back confirms it; after that the order's refunds are searched for
 *   the Action id in their note, and nothing is ever resent.
 * - Reply: the Action id is on a message in the Ticket's thread; the reply is then stored as an
 *   outbound Message, as a sent one is (not twice).
 *
 * Every check is kept in `reconcile_result`. Unconfirmed, the Action stays `unknown`; the Ticket is
 * the caller's to hand over. Runs in its own trace in the Ticket's session.
 */
export async function reconcileAction(input: { actionId: string; deps: ReconcileDeps }): Promise<ReconcileOutcome> {
  const { deps } = input;
  const action = await getAction({ db: deps.db, actionId: input.actionId });
  if (!action) return { kind: "unknown_action" };
  const { value } = await deps.tracing.withTrace({ sessionId: action.ticketId, name: "reconcile" }, (trace) =>
    reconcileUnknown({ action, deps, traceId: trace?.traceId ?? null }),
  );
  return value;
}

/** Reconcile inside a job that already has a trace (the executor, the cancel poll): reads the Action again first. */
export async function reconcileAtOnce(input: { actionId: string; deps: ReconcileCheckDeps; traceId: string | null }): Promise<ReconcileOutcome> {
  const action = await getAction({ db: input.deps.db, actionId: input.actionId });
  if (!action) return { kind: "unknown_action" };
  return reconcileUnknown({ action, deps: input.deps, traceId: input.traceId });
}

/** What a check found: confirmed (with the outside reference to keep, if any), or read and not confirmed. */
type Found = { confirmed: true; read: string; outsideRef?: string } | { confirmed: false; read: string };

async function reconcileUnknown(input: { action: Action; deps: ReconcileCheckDeps; traceId: string | null }): Promise<ReconcileOutcome> {
  const { action, deps, traceId } = input;
  if (action.state !== "unknown" || action.claimedAt === null) return { kind: "not_unknown" };
  const checkedAt = deps.now();

  let found: Found;
  try {
    found = await check(action, action.claimedAt, deps);
  } catch (error) {
    const read = foundNothingText(error);
    if (read) {
      found = { confirmed: false, read };
    } else {
      deps.log(`reconcile: couldn't check Action ${action.id} (${errorName(error)}), the sweep will check again`);
      const said = outcomeOfWriteError({ from: "thrown", error }).failureText;
      const result: ReconcileResult = { checkedAt: checkedAt.toISOString(), outcome: "couldnt_check", read: `Couldn't check: ${said}` };
      await recordReconcileResult({ db: deps.db, actionId: action.id, result });
      return { kind: "couldnt_check" };
    }
  }

  if (!found.confirmed) {
    const result: ReconcileResult = { checkedAt: checkedAt.toISOString(), outcome: "not_confirmed", read: found.read };
    await recordReconcileResult({ db: deps.db, actionId: action.id, result });
    return { kind: "not_confirmed" };
  }

  const result: ReconcileResult = { checkedAt: checkedAt.toISOString(), outcome: "confirmed", read: found.read };
  const { moved } = await moveAction({
    db: deps.db,
    actionId: action.id,
    from: "unknown",
    to: "succeeded",
    actor: RECONCILE,
    now: checkedAt,
    changes: { reconcileResult: result, ...(found.outsideRef ? { outsideRef: found.outsideRef } : {}) },
    audit: { traceId, detail: { reconcileEvidence: { ...result } } },
  });
  // An Operator settled it meanwhile.
  if (!moved) return { kind: "not_unknown" };
  if (action.kind === "send_reply" && found.outsideRef) await storeConfirmedReply(action, found.outsideRef, deps);
  return { kind: "confirmed" };
}

/**
 * A read that worked and found nothing to confirm: Shopify has no such order, or refused the
 * resent refund. Null for anything else, which means the check couldn't be made.
 */
function foundNothingText(error: unknown): string | null {
  if (!(error instanceof StoreError)) return null;
  const { detail } = error;
  if (detail.kind === "not_found") return `Shopify has no such ${detail.what}`;
  if (detail.kind === "user_error") return `Shopify refused the resent refund: ${detail.errors.map((e) => e.message).join("; ")}`;
  return null;
}

async function check(action: Action, claimedAt: Date, deps: ReconcileCheckDeps): Promise<Found> {
  switch (action.kind) {
    case "cancel_order": {
      const { variables } = JSON.parse(action.payload) as CancelOrderPayload;
      const { cancelledAt } = await deps.store.readCancelState(variables.orderId);
      return cancelledAt ? { confirmed: true, read: `The order was cancelled at ${cancelledAt}` } : { confirmed: false, read: "The order is not cancelled" };
    }
    case "update_shipping_address": {
      const payload = JSON.parse(action.payload) as UpdateShippingAddressPayload;
      const address = await deps.store.readShippingAddress(payload.variables.input.id);
      if (!address) return { confirmed: false, read: "The order has no shipping address" };
      const read = `The order's shipping address is ${addressLine(address)}`;
      return hasNewAddress(address, payload.variables.input.shippingAddress) ? { confirmed: true, read } : { confirmed: false, read };
    }
    case "refund_order": {
      const payload = JSON.parse(action.payload) as RefundOrderPayload;
      if (deps.now().getTime() < claimedAt.getTime() + KEY_WINDOW_MS) {
        // The stored payload as stored: the same key with the same request is the same refund.
        const { refundId } = await deps.store.createRefund(payload);
        return { confirmed: true, read: REFUND_RESENT, outsideRef: refundId };
      }
      const refunds = await deps.store.findRefundsByNote(payload.variables.input.orderId, action.id);
      const [refund] = refunds;
      return refund
        ? { confirmed: true, read: REFUND_FOUND, outsideRef: refund.id }
        : { confirmed: false, read: REFUND_NOT_FOUND };
    }
    case "send_reply": {
      const [ticket] = await deps.db.select({ threadId: tickets.gmailThreadId }).from(tickets).where(eq(tickets.id, action.ticketId));
      if (!ticket) return { confirmed: false, read: "The Ticket has no thread" };
      const inThread = await deps.inbox.listThreadActionIds(ticket.threadId);
      const ours = inThread.find((m) => m.actionId === action.id);
      return ours
        ? { confirmed: true, read: "The reply is in the Ticket's thread", outsideRef: ours.messageId }
        : { confirmed: false, read: "The reply isn't in the Ticket's thread" };
    }
  }
}

type ShippingAddressSent = UpdateShippingAddressPayload["variables"]["input"]["shippingAddress"];

/**
 * Shopify merges an address update, so the order shows the payload's location fields with the
 * recipient as it was, unless the payload named one. A province code Shopify doesn't know is kept
 * as the province name with no code.
 */
function hasNewAddress(address: SnapshotAddress, sent: ShippingAddressSent): boolean {
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);
  const province = same(address.provinceCode, sent.provinceCode) || (address.provinceCode === null && same(address.province, sent.provinceCode));
  return (
    same(address.address1, sent.address1) &&
    same(address.address2, sent.address2) &&
    same(address.city, sent.city) &&
    same(address.zip, sent.zip) &&
    same(address.countryCode, sent.countryCode) &&
    province &&
    (sent.firstName === undefined || same(address.firstName, sent.firstName)) &&
    (sent.lastName === undefined || same(address.lastName, sent.lastName))
  );
}

function addressLine(a: SnapshotAddress): string {
  return [a.address1, a.address2, a.city, [a.provinceCode ?? a.province, a.zip].filter(Boolean).join(" "), a.countryCode].filter(Boolean).join(", ");
}

/** Stores a reply reconcile found in Gmail as an outbound Message, as the executor stores one it sent. */
async function storeConfirmedReply(reply: Action, messageId: string, deps: ReconcileCheckDeps): Promise<void> {
  const text = replyText(reply);
  const send = await replyArguments({ db: deps.db, ticketId: reply.ticketId, body: text, actionId: reply.id });
  if (!send) return;
  await storeSentReply({ db: deps.db, inbox: deps.inbox, send, sent: { messageId, threadId: send.threadId }, bodyMaxChars: deps.bodyMaxChars, now: deps.now() });
}
