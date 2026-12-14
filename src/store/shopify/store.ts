import { StoreError } from "../errors";
import { normaliseEmail, selectEmailMatches } from "../email-match";
import { normaliseOrderNumber } from "../order-number";
import { snapshotSchema, type Money, type OrderRef, type RefundLines, type Snapshot, type Store, type SuggestedRefund } from "../snapshot";
import type { ShopifyClient } from "./client";

const FIND_BY_NAME = `query($query: String!) {
  orders(first: 10, query: $query) { nodes { id name email processedAt } }
}`;

// Newest first from Shopify, wide enough that exact-match filtering still
// leaves a full page of results.
const FIND_BY_EMAIL = `query($query: String!) {
  orders(first: 50, query: $query, sortKey: PROCESSED_AT, reverse: true) { nodes { id name email processedAt } }
}`;

const SNAPSHOT_QUERY = `query($id: ID!) {
  order(id: $id) {
    id name email processedAt currencyCode
    displayFulfillmentStatus displayFinancialStatus returnStatus cancelledAt cancelReason
    customer { firstName }
    lineItems(first: 100) { nodes { id title quantity unfulfilledQuantity refundableQuantity } }
    totalPriceSet { shopMoney { amount currencyCode } }
    totalRefundedSet { shopMoney { amount currencyCode } }
    refunds { id createdAt note totalRefundedSet { shopMoney { amount currencyCode } } }
    shippingAddress { firstName lastName address1 address2 city province provinceCode zip country countryCodeV2 }
    fulfillments(first: 20) {
      id createdAt status displayStatus estimatedDeliveryAt deliveredAt
      trackingInfo { company number url }
      events(first: 50) { nodes { status happenedAt message } }
    }
  }
}`;

const REFUNDABLE_LINES = `query($id: ID!) {
  order(id: $id) { lineItems(first: 100) { nodes { id refundableQuantity } } }
}`;

const SUGGESTED_REFUND = `query($id: ID!, $lines: [RefundLineItemInput!]) {
  order(id: $id) {
    suggestedRefund(refundLineItems: $lines) {
      amountSet { shopMoney { amount currencyCode } }
      refundLineItems { quantity lineItem { id title } }
      suggestedTransactions {
        kind gateway
        amountSet { shopMoney { amount currencyCode } }
        parentTransaction { id }
      }
    }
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
  displayFulfillmentStatus: string;
  displayFinancialStatus: string | null;
  returnStatus: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  customer: { firstName: string | null } | null;
  lineItems: {
    nodes: { id: string; title: string; quantity: number; unfulfilledQuantity: number; refundableQuantity: number }[];
  };
  totalPriceSet: { shopMoney: Money };
  totalRefundedSet: { shopMoney: Money };
  refunds: { id: string; createdAt: string; note: string | null; totalRefundedSet: { shopMoney: Money } }[];
  shippingAddress: {
    firstName: string | null;
    lastName: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    province: string | null;
    provinceCode: string | null;
    zip: string | null;
    country: string | null;
    countryCodeV2: string | null;
  } | null;
  fulfillments: {
    id: string;
    createdAt: string;
    status: string;
    displayStatus: string | null;
    estimatedDeliveryAt: string | null;
    deliveredAt: string | null;
    trackingInfo: { company: string | null; number: string | null; url: string | null }[];
    events: { nodes: { status: string; happenedAt: string; message: string | null }[] };
  }[];
}

export interface ShopifyStoreOptions {
  /** Most orders `findOrdersByEmail` returns. */
  emailLookupLimit?: number;
}

export function createShopifyStore(client: ShopifyClient, opts: ShopifyStoreOptions = {}): Store {
  return {
    async findOrdersByNumber(rawText): Promise<OrderRef[]> {
      const name = normaliseOrderNumber(rawText);
      if (!name) return [];
      const data = await client.read<{ orders: { nodes: OrderNode[] } }>(FIND_BY_NAME, {
        query: `name:${name}`,
      });
      return data.orders.nodes
        .filter((o) => o.name === name)
        .map((o) => ({ id: o.id, name: o.name, email: o.email, processedAt: o.processedAt }));
    },

    async findOrdersByEmail(email): Promise<OrderRef[]> {
      const wanted = normaliseEmail(email);
      if (!wanted) return [];
      const data = await client.read<{ orders: { nodes: OrderNode[] } }>(FIND_BY_EMAIL, {
        query: `email:"${wanted.replace(/["\\]/g, "")}"`,
      });
      const refs = data.orders.nodes.map((o) => ({
        id: o.id,
        name: o.name,
        email: o.email,
        processedAt: o.processedAt,
      }));
      return selectEmailMatches(refs, wanted, opts.emailLookupLimit);
    },

    async previewRefund(orderId, lines: RefundLines): Promise<SuggestedRefund> {
      let wanted: { lineItemId: string; quantity: number }[];
      if (lines === "whole_order") {
        const data = await client.read<{
          order: { lineItems: { nodes: { id: string; refundableQuantity: number }[] } } | null;
        }>(REFUNDABLE_LINES, { id: orderId });
        if (!data.order) throw new StoreError({ kind: "not_found", what: "order" });
        wanted = data.order.lineItems.nodes
          .filter((l) => l.refundableQuantity > 0)
          .map((l) => ({ lineItemId: l.id, quantity: l.refundableQuantity }));
      } else {
        wanted = lines;
      }
      const data = await client.read<{
        order: {
          suggestedRefund: {
            amountSet: { shopMoney: Money };
            refundLineItems: { quantity: number; lineItem: { id: string; title: string } }[];
            suggestedTransactions: {
              kind: "SUGGESTED_REFUND";
              gateway: string;
              amountSet: { shopMoney: Money };
              parentTransaction: { id: string } | null;
            }[];
          };
        } | null;
      }>(SUGGESTED_REFUND, { id: orderId, lines: wanted });
      if (!data.order) throw new StoreError({ kind: "not_found", what: "order" });
      const r = data.order.suggestedRefund;
      return {
        amount: r.amountSet.shopMoney,
        refundLineItems: r.refundLineItems.map((l) => ({
          lineItemId: l.lineItem.id,
          title: l.lineItem.title,
          quantity: l.quantity,
        })),
        // A transaction without a parent cannot be refunded against, so it is left out.
        transactions: r.suggestedTransactions.flatMap((t) =>
          t.parentTransaction
            ? [{ kind: t.kind, gateway: t.gateway, amount: t.amountSet.shopMoney, parentId: t.parentTransaction.id }]
            : [],
        ),
      };
    },

    async buildSnapshot(orderId): Promise<Snapshot> {
      const data = await client.read<{ order: SnapshotNode | null }>(SNAPSHOT_QUERY, { id: orderId });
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
        fulfillmentStatus: o.displayFulfillmentStatus,
        financialStatus: o.displayFinancialStatus,
        returnStatus: o.returnStatus,
        cancelledAt: o.cancelledAt,
        cancelReason: o.cancelReason,
        lineItems: o.lineItems.nodes.map((l) => ({
          id: l.id,
          title: l.title,
          quantity: l.quantity,
          fulfilledQuantity: Math.max(0, l.quantity - l.unfulfilledQuantity),
          refundedQuantity: l.quantity - l.refundableQuantity,
          unfulfilledQuantity: l.unfulfilledQuantity,
        })),
        totals: { orderTotal: o.totalPriceSet.shopMoney, totalRefunded: o.totalRefundedSet.shopMoney },
        refunds: o.refunds.map((r) => ({
          id: r.id,
          createdAt: r.createdAt,
          amount: r.totalRefundedSet.shopMoney,
          note: r.note,
        })),
        shippingAddress: o.shippingAddress
          ? {
              firstName: o.shippingAddress.firstName,
              lastName: o.shippingAddress.lastName,
              address1: o.shippingAddress.address1,
              address2: o.shippingAddress.address2,
              city: o.shippingAddress.city,
              province: o.shippingAddress.province,
              provinceCode: o.shippingAddress.provinceCode,
              zip: o.shippingAddress.zip,
              country: o.shippingAddress.country,
              countryCode: o.shippingAddress.countryCodeV2,
            }
          : null,
        fulfillments: o.fulfillments.map((f) => ({
          id: f.id,
          createdAt: f.createdAt,
          status: f.status,
          displayStatus: f.displayStatus,
          carrier: f.trackingInfo[0]?.company ?? null,
          trackingNumber: f.trackingInfo[0]?.number ?? null,
          trackingUrl: f.trackingInfo[0]?.url ?? null,
          estimatedDeliveryAt: f.estimatedDeliveryAt,
          deliveredAt: f.deliveredAt,
          events: f.events.nodes.map((e) => ({ status: e.status, happenedAt: e.happenedAt, message: e.message })),
        })),
      });
    },
  };
}
