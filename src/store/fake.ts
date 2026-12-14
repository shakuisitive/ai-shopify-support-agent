import { sharedOrders, type SharedOrder } from "../evals/orders";
import { StoreError } from "./errors";
import { selectEmailMatches } from "./email-match";
import { normaliseOrderNumber } from "./order-number";
import { snapshotSchema, type SnapshotAddress, type Store } from "./snapshot";
import type { StoreWrites } from "./writes";

export interface FakeStoreOptions {
  /** Fixed clock; order ages in the definition are relative to it. */
  now: Date;
  /** Extra orders that exist only for this fake. */
  extraOrders?: SharedOrder[];
  /** Most orders `findOrdersByEmail` returns. */
  emailLookupLimit?: number;
  /** Make an operation fail as if the store could not be reached. */
  unreachable?: Partial<Record<keyof Store | keyof StoreWrites, boolean>>;
}

export function createFakeStore(opts: FakeStoreOptions): Store & StoreWrites {
  const orders = [...sharedOrders, ...(opts.extraOrders ?? [])].map((o) => structuredClone(o));
  const processedAt = (o: SharedOrder) =>
    new Date(opts.now.getTime() - o.processedDaysAgo * 86_400_000).toISOString().replace(".000Z", "Z");
  const guard = (op: keyof Store | keyof StoreWrites) => {
    if (opts.unreachable?.[op]) throw new StoreError({ kind: "unreachable", message: "injected fault" });
  };

  return {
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
        cancelledAt: o.cancelledAt ?? null,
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
        refunds: (o.refunds ?? []).map((r) => structuredClone(r)),
        shippingAddress: o.shippingAddress ? { ...o.shippingAddress } : null,
        fulfillments: (o.fulfillments ?? []).map((f) => structuredClone(f)),
      });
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
}

/** Province codes whose names Shopify returned in recorded runs (US). */
const RECORDED_PROVINCES: Record<string, string> = { NY: "New York", CA: "California" };

const emptyAddress: SnapshotAddress = {
  firstName: null, lastName: null, address1: null, address2: null, city: null,
  province: null, provinceCode: null, zip: null, country: null, countryCode: null,
};
