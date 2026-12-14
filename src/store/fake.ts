import { sharedOrders, type SharedOrder } from "../evals/orders";
import { StoreError } from "./errors";
import { DEFAULT_EMAIL_LOOKUP_LIMIT, selectEmailMatches } from "./email-match";
import { normaliseOrderNumber } from "./order-number";
import { snapshotSchema, type Store } from "./snapshot";

export interface FakeStoreOptions {
  /** Fixed clock; order ages in the definition are relative to it. */
  now: Date;
  /** Extra orders that exist only for this fake. */
  extraOrders?: SharedOrder[];
  /** Most orders `findOrdersByEmail` returns. */
  emailLookupLimit?: number;
  /** Make an operation fail as if the store could not be reached. */
  unreachable?: Partial<Record<keyof Store, boolean>>;
}

export function createFakeStore(opts: FakeStoreOptions): Store {
  const orders = [...sharedOrders, ...(opts.extraOrders ?? [])];
  const processedAt = (o: SharedOrder) =>
    new Date(opts.now.getTime() - o.processedDaysAgo * 86_400_000).toISOString().replace(".000Z", "Z");
  const guard = (op: keyof Store) => {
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
      return selectEmailMatches(refs, email, opts.emailLookupLimit ?? DEFAULT_EMAIL_LOOKUP_LIMIT);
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
        lineItems: o.lineItems.map((l) => ({ ...l })),
        totals: {
          orderTotal: { amount: o.total, currencyCode: o.currency },
          totalRefunded: { amount: o.totalRefunded, currencyCode: o.currency },
        },
      });
    },
  };
}
