import { StoreError } from "../errors";
import { normaliseOrderNumber } from "../order-number";
import { snapshotSchema, type OrderRef, type Snapshot, type Store } from "../snapshot";
import type { ShopifyClient } from "./client";

const FIND_BY_NAME = `query($query: String!) {
  orders(first: 10, query: $query) { nodes { id name email processedAt } }
}`;

const SNAPSHOT_QUERY = `query($id: ID!) {
  order(id: $id) {
    id name email processedAt currencyCode
    customer { firstName }
    lineItems(first: 100) { nodes { id title quantity } }
    totalPriceSet { shopMoney { amount currencyCode } }
    totalRefundedSet { shopMoney { amount currencyCode } }
  }
}`;

interface OrderNode {
  id: string;
  name: string;
  email: string | null;
  processedAt: string;
}

interface SnapshotNode extends OrderNode {
  currencyCode: string;
  customer: { firstName: string | null } | null;
  lineItems: { nodes: { id: string; title: string; quantity: number }[] };
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  totalRefundedSet: { shopMoney: { amount: string; currencyCode: string } };
}

export function createShopifyStore(client: ShopifyClient): Store {
  return {
    async findOrdersByNumber(rawText): Promise<OrderRef[]> {
      const name = normaliseOrderNumber(rawText);
      if (!name) return [];
      const data = await client.graphql<{ orders: { nodes: OrderNode[] } }>(FIND_BY_NAME, {
        query: `name:${name}`,
      });
      return data.orders.nodes
        .filter((o) => o.name === name)
        .map((o) => ({ id: o.id, name: o.name, email: o.email, processedAt: o.processedAt }));
    },

    async buildSnapshot(orderId): Promise<Snapshot> {
      const data = await client.graphql<{ order: SnapshotNode | null }>(SNAPSHOT_QUERY, { id: orderId });
      const o = data.order;
      if (!o) throw new StoreError({ kind: "not_found", what: "order" });
      return snapshotSchema.parse({
        schemaVersion: 1,
        orderId: o.id,
        name: o.name,
        email: o.email,
        customerFirstName: o.customer?.firstName ?? null,
        processedAt: o.processedAt,
        currency: o.currencyCode,
        lineItems: o.lineItems.nodes.map((l) => ({ id: l.id, title: l.title, quantity: l.quantity })),
        totals: { orderTotal: o.totalPriceSet.shopMoney, totalRefunded: o.totalRefundedSet.shopMoney },
      });
    },
  };
}
