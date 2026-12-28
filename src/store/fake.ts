import {
  evalEmailOf,
  sharedOrderSchema,
  sharedOrders,
  type DayOffset,
  type EmailedOrder,
  type SharedOrder,
  type SharedRefund,
} from "../evals/orders";
import { DEFAULT_STORE_TIMEZONE } from "../config/env";
import { instantDaysAgo } from "./fake-dates";
import { StoreError } from "./errors";
import { selectEmailMatches } from "./email-match";
import { normaliseOrderNumber } from "./order-number";
import { snapshotSchema, type RefundLines, type SnapshotAddress, type Store, type SuggestedRefund } from "./snapshot";
import type { StoreWrites } from "./writes";

export interface FakeStoreOptions {
  /** Fixed clock; order ages in the definition are relative to it. */
  now: Date;
  /** Store timezone. Calendar-day offsets in orders are counted in it. Defaults to the configured store default. */
  timeZone?: string;
  /** Extra orders that exist only for this fake. */
  extraOrders?: SharedOrder[];
  /** Most orders `findOrdersByEmail` returns. */
  emailLookupLimit?: number;
  /** Make an operation fail as if the store could not be reached. */
  unreachable?: Partial<Record<keyof Store | keyof StoreWrites, boolean>>;
  /** Make a write unclear, as if the answer was lost: it throws `unclear`, with the change applied or not. */
  unclear?: Partial<Record<UnclearWrite, { applied: boolean }>>;
}

type UnclearWrite = keyof Pick<StoreWrites, "createRefund" | "startCancel" | "updateShippingAddress">;

export function createFakeStore(opts: FakeStoreOptions): Store & StoreWrites {
  // Parsing checks each order and gives the fake its own copy. A tag becomes the eval stand-in address.
  const orders: EmailedOrder[] = [...sharedOrders, ...(opts.extraOrders ?? [])].map((o) => {
    const parsed = sharedOrderSchema.parse(o);
    const { emailTag: _tag, ...order } = parsed;
    return { ...order, email: evalEmailOf(parsed) };
  });
  const timeZone = opts.timeZone ?? DEFAULT_STORE_TIMEZONE;
  const at = (offset: DayOffset) => instantDaysAgo(opts.now, timeZone, offset);
  const refundOf = ({ at: when, ...r }: SharedRefund) => ({ ...r, createdAt: at(when) });
  const processedAt = (o: SharedOrder) => at({ daysAgo: o.processedDaysAgo, time: o.processedTime });
  const guard = (op: keyof Store | keyof StoreWrites) => {
    if (opts.unreachable?.[op]) throw new StoreError({ kind: "unreachable", message: "injected fault" });
  };

  const hundredths = (amount: string) => Math.round(parseFloat(amount) * 100);
  // Shopify writes money as "18.0": at least one decimal, no padding.
  const money = (h: number) => (h / 100).toFixed(2).replace(/(\.\d)0$/, "$1");
  const unitPrice = (o: SharedOrder, l: SharedOrder["lineItems"][number]) =>
    l.unitPrice !== undefined
      ? hundredths(l.unitPrice)
      : Math.round(hundredths(o.total) / o.lineItems.reduce((n, x) => n + x.quantity, 0));
  const refundable = (l: SharedOrder["lineItems"][number]) => l.quantity - (l.refundedQuantity ?? 0);
  // Shopify remembers a key with the payload it came with. The fake remembers it for good.
  const idempotent = new Map<string, { sent: string; refundId: string }>();
  let refundCount = 0;
  // A cancel job is not done on the first look, as with Shopify's async job.
  const jobs = new Map<string, { orderId: string; refund: boolean; looks: number; applied: boolean }>();

  const store: Store & StoreWrites = {
    async findOrdersByNumber(rawText) {
      guard("findOrdersByNumber");
      const name = normaliseOrderNumber(rawText);
      if (!name) return [];
      return orders
        .filter((o) => o.name === name)
        .map((o) => ({ id: o.id, name: o.name, email: o.email, processedAt: processedAt(o) }));
    },
    async findOrdersByEmail(email) {
      guard("findOrdersByEmail");
      const refs = orders.map((o) => ({ id: o.id, name: o.name, email: o.email, processedAt: processedAt(o) }));
      return selectEmailMatches(refs, email, opts.emailLookupLimit);
    },
    async buildSnapshot(orderId) {
      guard("buildSnapshot");
      const o = orders.find((x) => x.id === orderId);
      if (!o) throw new StoreError({ kind: "not_found", what: "order" });
      return snapshotSchema.parse({
        schemaVersion: 1,
        orderId: o.id,
        name: o.name,
        email: o.email,
        customerFirstName: o.customerFirstName,
        processedAt: processedAt(o),
        currency: o.currency,
        fulfillmentStatus: o.fulfillmentStatus ?? "UNFULFILLED",
        financialStatus: o.financialStatus === undefined ? "PAID" : o.financialStatus,
        returnStatus: o.returnStatus ?? "NO_RETURN",
        cancelledAt: o.cancelled ? at(o.cancelled) : null,
        cancelReason: o.cancelReason ?? null,
        lineItems: o.lineItems.map((l) => {
          const fulfilled = l.fulfilledQuantity ?? 0;
          return {
            id: l.id,
            title: l.title,
            quantity: l.quantity,
            fulfilledQuantity: fulfilled,
            refundedQuantity: l.refundedQuantity ?? 0,
            unfulfilledQuantity: l.unfulfilledQuantity ?? l.quantity - fulfilled,
          };
        }),
        totals: {
          orderTotal: { amount: o.total, currencyCode: o.currency },
          totalRefunded: { amount: o.totalRefunded, currencyCode: o.currency },
        },
        refunds: (o.refunds ?? []).map(refundOf),
        shippingAddress: o.shippingAddress ? { ...o.shippingAddress } : null,
        fulfillments: (o.fulfillments ?? []).map(({ created, delivered, events, ...f }) => ({
          ...f,
          createdAt: at(created),
          deliveredAt: delivered ? at(delivered) : null,
          events: events.map(({ at: when, ...e }) => ({ ...e, happenedAt: at(when) })),
        })),
      });
    },

    async previewRefund(orderId, lines: RefundLines): Promise<SuggestedRefund> {
      guard("previewRefund");
      const o = orders.find((x) => x.id === orderId);
      if (!o) throw new StoreError({ kind: "not_found", what: "order" });
      const wanted =
        lines === "whole_order"
          ? o.lineItems.filter((l) => refundable(l) > 0).map((l) => ({ lineItemId: l.id, quantity: refundable(l) }))
          : lines;
      const refundLineItems: SuggestedRefund["refundLineItems"] = [];
      let total = 0;
      for (const w of wanted) {
        const l = o.lineItems.find((x) => x.id === w.lineItemId);
        // Not recorded: what Shopify does with an unknown line or too large a quantity. The fake skips and caps.
        if (!l) continue;
        const quantity = Math.min(w.quantity, refundable(l));
        if (quantity <= 0) continue;
        refundLineItems.push({ lineItemId: l.id, title: l.title, quantity });
        total += quantity * unitPrice(o, l);
      }
      const amount = { amount: money(total), currencyCode: o.currency };
      const parentId = `gid://shopify/OrderTransaction/${o.id.split("/").pop()}`;
      return {
        amount,
        refundLineItems,
        transactions: total ? [{ kind: "SUGGESTED_REFUND", gateway: "manual", amount, parentId }] : [],
      };
    },

    async createRefund(payload) {
      guard("createRefund");
      const { input, key } = payload.variables;
      const sent = JSON.stringify(input);
      const seen = idempotent.get(key);
      if (seen) {
        if (seen.sent !== sent) {
          throw new StoreError({
            kind: "user_error",
            errors: [{ message: "Idempotency key has been used with a different request payload", field: null }],
          });
        }
        return { refundId: seen.refundId };
      }
      const o = orders.find((x) => x.id === input.orderId);
      if (!o) throw new StoreError({ kind: "user_error", errors: [{ message: "Order does not exist", field: ["orderId"] }] });
      const amount = input.transactions.reduce((n, t) => n + hundredths(t.amount), 0);
      for (const l of input.refundLineItems) {
        const line = o.lineItems.find((x) => x.id === l.lineItemId);
        if (line) line.refundedQuantity = (line.refundedQuantity ?? 0) + l.quantity;
      }
      const refundId = `gid://shopify/Refund/fake-${++refundCount}`;
      o.refunds = [
        ...(o.refunds ?? []),
        {
          id: refundId,
          at: { daysAgo: 0 },
          amount: { amount: money(amount), currencyCode: o.currency },
          note: input.note,
        },
      ];
      o.totalRefunded = money(hundredths(o.totalRefunded) + amount);
      o.financialStatus = hundredths(o.totalRefunded) >= hundredths(o.total) ? "REFUNDED" : "PARTIALLY_REFUNDED";
      idempotent.set(key, { sent, refundId });
      return { refundId };
    },
    async findRefundsByNote(orderId, actionId) {
      guard("findRefundsByNote");
      const o = orders.find((x) => x.id === orderId);
      if (!o) throw new StoreError({ kind: "not_found", what: "order" });
      return (o.refunds ?? []).filter((r) => r.note?.includes(actionId)).map(refundOf);
    },

    async startCancel(payload) {
      guard("startCancel");
      const { orderId, refundMethod } = payload.variables;
      const o = orders.find((x) => x.id === orderId);
      if (!o) throw new StoreError({ kind: "user_error", errors: [{ message: "Order does not exist", field: ["orderId"], code: "NOT_FOUND" }] });
      if (o.fulfillmentStatus === "FULFILLED" || o.fulfillmentStatus === "PARTIALLY_FULFILLED") {
        throw new StoreError({
          kind: "user_error",
          errors: [{ message: "Cannot cancel an order that has outstanding fulfillments", field: ["orderId"], code: "INVALID" }],
        });
      }
      const jobId = `gid://shopify/Job/fake-${jobs.size + 1}`;
      jobs.set(jobId, { orderId, refund: !!refundMethod, looks: 0, applied: false });
      return jobId;
    },
    async pollJob(jobId) {
      guard("pollJob");
      const job = jobs.get(jobId);
      if (!job) throw new StoreError({ kind: "not_found", what: "job" });
      job.looks++;
      if (job.looks < 2) return { done: false };
      if (!job.applied) {
        job.applied = true;
        const o = orders.find((x) => x.id === job.orderId)!;
        o.cancelled = { daysAgo: 0 };
        o.cancelReason = "CUSTOMER";
        if (job.refund) {
          // The whole remaining balance goes back to the original payment methods.
          const left = hundredths(o.total) - hundredths(o.totalRefunded);
          o.refunds = [
            ...(o.refunds ?? []),
            {
              id: `gid://shopify/Refund/fake-${++refundCount}`,
              at: { daysAgo: 0 },
              amount: { amount: money(left), currencyCode: o.currency },
              note: "Order canceled",
            },
          ];
          o.totalRefunded = o.total;
          o.financialStatus = "REFUNDED";
          // As Shopify records it: every unshipped unit is refunded and nothing is left to fulfill.
          o.lineItems = o.lineItems.map((l) => ({
            ...l,
            unfulfilledQuantity: l.unfulfilledQuantity ?? l.quantity - (l.fulfilledQuantity ?? 0),
            refundedQuantity: Math.max(l.refundedQuantity ?? 0, l.quantity - (l.fulfilledQuantity ?? 0)),
          }));
          o.fulfillmentStatus = "FULFILLMENT_NOT_REQUIRED";
        }
      }
      return { done: true };
    },
    async readCancelState(orderId) {
      guard("readCancelState");
      const o = orders.find((x) => x.id === orderId);
      if (!o) throw new StoreError({ kind: "not_found", what: "order" });
      return { cancelledAt: o.cancelled ? at(o.cancelled) : null };
    },

    async updateShippingAddress(payload) {
      guard("updateShippingAddress");
      const { id, shippingAddress } = payload.variables.input;
      const o = orders.find((x) => x.id === id);
      // Shopify reports an unknown order as a user error, not a missing resource.
      if (!o) throw new StoreError({ kind: "user_error", errors: [{ message: "Order does not exist", field: ["id"] }] });
      // Like Shopify, this merges: a key that is left out keeps its value and only
      // an explicit null clears it (recorded live, 2026-12-14).
      const next = { ...(o.shippingAddress ?? emptyAddress) };
      const sent = shippingAddress as Partial<Record<string, string | null>>;
      for (const key of ["firstName", "lastName", "address1", "address2", "city", "zip"] as const) {
        if (sent[key] !== undefined) next[key] = sent[key];
      }
      if (sent.provinceCode !== undefined) {
        const known = sent.provinceCode === null ? undefined : RECORDED_PROVINCES[sent.provinceCode];
        // Shopify resolves a code it knows to the province name and keeps the code. For a code it
        // did not know (Pakistan "PB") it stored the code as the name and left its own code empty.
        next.province = sent.provinceCode === null ? null : (known ?? sent.provinceCode);
        next.provinceCode = known ? sent.provinceCode : null;
      }
      if (sent.countryCode !== undefined && sent.countryCode !== next.countryCode) {
        // The country name is unknown for a new code. Never keep the old one.
        next.country = null;
        next.countryCode = sent.countryCode;
      }
      o.shippingAddress = next;
    },
    async readShippingAddress(orderId) {
      guard("readShippingAddress");
      const o = orders.find((x) => x.id === orderId);
      if (!o) throw new StoreError({ kind: "not_found", what: "order" });
      return o.shippingAddress ? { ...o.shippingAddress } : null;
    },
  };
  return withUnclearWrites(store, opts.unclear ?? {});
}

/** Wraps each write named in `unclear` so it throws `unclear`, after applying the change when asked to. */
function withUnclearWrites(store: Store & StoreWrites, unclear: NonNullable<FakeStoreOptions["unclear"]>): Store & StoreWrites {
  const wrapped = { ...store };
  for (const [op, how] of Object.entries(unclear) as [UnclearWrite, { applied: boolean }][]) {
    const write = store[op] as (payload: never) => Promise<unknown>;
    (wrapped as Record<UnclearWrite, unknown>)[op] = async (payload: never) => {
      if (how.applied) await write(payload);
      throw new StoreError({ kind: "unclear", message: "injected fault: the answer was lost" });
    };
  }
  return wrapped;
}

/** Province codes whose names Shopify returned in recorded runs (US). */
const RECORDED_PROVINCES: Record<string, string> = { NY: "New York", CA: "California" };

const emptyAddress: SnapshotAddress = {
  firstName: null, lastName: null, address1: null, address2: null, city: null,
  province: null, provinceCode: null, zip: null, country: null, countryCode: null,
};
