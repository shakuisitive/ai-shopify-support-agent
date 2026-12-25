// SEED-ONLY. Creates and deletes orders. The web and worker entry points must never
// reach this file; src/store/seed-import-graph.test.ts enforces that.
import { StoreError } from "../errors";
import { createShopifyClient, type ShopifyClient, type ShopifyClientOptions, type ShopifyConfig } from "./client";

export const SEED_TAG_PREFIX = "seed:";

/** A seed guard refused the call before anything was sent. */
export class SeedGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeedGuardError";
  }
}

const CREATE_ORDER = `mutation create($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
  orderCreate(order: $order, options: $options) {
    order { id name }
    userErrors { field message code }
  }
}`;

const CREATE_FULFILLMENT = `mutation f($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) {
    fulfillment { id }
    userErrors { field message }
  }
}`;

const CREATE_FULFILLMENT_EVENT = `mutation e($fulfillmentEvent: FulfillmentEventInput!) {
  fulfillmentEventCreate(fulfillmentEvent: $fulfillmentEvent) {
    fulfillmentEvent { id }
    userErrors { field message }
  }
}`;

const DELETE_ORDER = `mutation($orderId: ID!) {
  orderDelete(orderId: $orderId) {
    deletedId
    userErrors { field message code }
  }
}`;

const READ_ORDER_TAGS = `query($id: ID!) {
  order(id: $id) { id tags }
}`;

// Seed orders have one or two fulfillment orders of a few lines, well under these pages;
// a fuller page is refused rather than read partly.
const READ_FULFILLMENT_ORDERS = `query($id: ID!) {
  order(id: $id) {
    id
    fulfillmentOrders(first: 50) {
      pageInfo { hasNextPage }
      nodes {
        id
        status
        lineItems(first: 100) {
          pageInfo { hasNextPage }
          nodes { id totalQuantity remainingQuantity lineItem { id title } }
        }
      }
    }
  }
}`;

const FIND_BY_TAG = `query($query: String!) {
  orders(first: 100, query: $query) {
    nodes { id name tags }
  }
}`;

// Loose on purpose: the seed owns the order shape. Notification flags are
// not part of these types because this module fixes them.
export type SeedOrderInput = Record<string, unknown>;
export type SeedFulfillmentInput = Record<string, unknown> & {
  lineItemsByFulfillmentOrder: Record<string, unknown>[];
};
export interface SeedFulfillmentEventInput {
  fulfillmentId: string;
  status: string;
  happenedAt?: string;
  message?: string;
}
export interface SeedOrderRef {
  id: string;
  name: string;
  tags: string[];
}

export interface SeedFulfillmentOrderLine {
  /** The fulfillment-order line item id that fulfillmentCreate takes. */
  id: string;
  /** The order line item it fulfils. */
  lineItemId: string;
  title: string;
  totalQuantity: number;
  remainingQuantity: number;
}
export interface SeedFulfillmentOrder {
  id: string;
  /** Shopify's FulfillmentOrderStatus, e.g. OPEN, IN_PROGRESS, CLOSED. */
  status: string;
  lineItems: SeedFulfillmentOrderLine[];
}

interface FulfillmentOrdersResponse {
  order: {
    fulfillmentOrders: {
      pageInfo: { hasNextPage: boolean };
      nodes: {
        id: string;
        status: string;
        lineItems: {
          pageInfo: { hasNextPage: boolean };
          nodes: {
            id: string;
            totalQuantity: number;
            remainingQuantity: number;
            lineItem: { id: string; title: string };
          }[];
        };
      }[];
    };
  } | null;
}

export interface SeedClient {
  orderCreate(order: SeedOrderInput, options?: Record<string, unknown>): Promise<{ id: string; name: string }>;
  fulfillmentCreate(fulfillment: SeedFulfillmentInput): Promise<{ id: string }>;
  fulfillmentEventCreate(event: SeedFulfillmentEventInput): Promise<{ id: string }>;
  /** The order's fulfillment orders, with the ids and quantities fulfillmentCreate needs. */
  fulfillmentOrders(orderId: string): Promise<SeedFulfillmentOrder[]>;
  /** Refuses an order that does not carry a `seed:` tag. */
  orderDelete(orderId: string): Promise<void>;
  /** Orders carrying exactly this tag, which must start with `seed:`. */
  findBySeedTag(tag: string): Promise<SeedOrderRef[]>;
}

interface UserErrors {
  userErrors: { field?: string[] | null; message: string; code?: string | null }[];
}

function unwrap<T extends UserErrors>(payload: T): T {
  if (payload.userErrors.length > 0) throw new StoreError({ kind: "user_error", errors: payload.userErrors });
  return payload;
}

export function createSeedClientFrom(client: ShopifyClient): SeedClient {
  return {
    async orderCreate(order, options) {
      const data = await client.write<{ orderCreate: UserErrors & { order: { id: string; name: string } | null } }>(
        CREATE_ORDER,
        // Spread first so the fixed flags always win.
        { order, options: { ...options, sendReceipt: false, sendFulfillmentReceipt: false } },
      );
      const created = unwrap(data.orderCreate).order;
      if (!created) throw new StoreError({ kind: "unclear", message: "orderCreate returned no order" });
      return created;
    },

    async fulfillmentCreate(fulfillment) {
      const data = await client.write<{ fulfillmentCreate: UserErrors & { fulfillment: { id: string } | null } }>(
        CREATE_FULFILLMENT,
        { fulfillment: { ...fulfillment, notifyCustomer: false } },
      );
      const created = unwrap(data.fulfillmentCreate).fulfillment;
      if (!created) throw new StoreError({ kind: "unclear", message: "fulfillmentCreate returned no fulfillment" });
      return created;
    },

    async fulfillmentEventCreate(event) {
      const data = await client.write<{
        fulfillmentEventCreate: UserErrors & { fulfillmentEvent: { id: string } | null };
      }>(CREATE_FULFILLMENT_EVENT, { fulfillmentEvent: event });
      const created = unwrap(data.fulfillmentEventCreate).fulfillmentEvent;
      if (!created) throw new StoreError({ kind: "unclear", message: "fulfillmentEventCreate returned no event" });
      return created;
    },

    async fulfillmentOrders(orderId) {
      const data = await client.read<FulfillmentOrdersResponse>(READ_FULFILLMENT_ORDERS, { id: orderId });
      if (!data.order) throw new StoreError({ kind: "not_found", what: "order" });
      const page = data.order.fulfillmentOrders;
      if (page.pageInfo.hasNextPage) throw new Error(`${orderId} has more fulfillment orders than one page`);
      return page.nodes.map((fo) => {
        if (fo.lineItems.pageInfo.hasNextPage) throw new Error(`${fo.id} has more line items than one page`);
        return {
          id: fo.id,
          status: fo.status,
          lineItems: fo.lineItems.nodes.map((li) => ({
            id: li.id,
            lineItemId: li.lineItem.id,
            title: li.lineItem.title,
            totalQuantity: li.totalQuantity,
            remainingQuantity: li.remainingQuantity,
          })),
        };
      });
    },

    async orderDelete(orderId) {
      const data = await client.read<{ order: { id: string; tags: string[] } | null }>(READ_ORDER_TAGS, { id: orderId });
      if (!data.order) throw new SeedGuardError(`refusing to delete ${orderId}: order not found`);
      if (!data.order.tags.some((t) => t.startsWith(SEED_TAG_PREFIX))) {
        throw new SeedGuardError(`refusing to delete ${orderId}: no ${SEED_TAG_PREFIX} tag`);
      }
      const result = await client.write<{ orderDelete: UserErrors }>(DELETE_ORDER, { orderId });
      unwrap(result.orderDelete);
    },

    async findBySeedTag(tag) {
      if (!tag.startsWith(SEED_TAG_PREFIX)) {
        throw new SeedGuardError(`tag must start with ${SEED_TAG_PREFIX}`);
      }
      const data = await client.read<{ orders: { nodes: SeedOrderRef[] } }>(FIND_BY_TAG, {
        query: `tag:"${tag.replaceAll('"', "")}"`,
      });
      return data.orders.nodes;
    },
  };
}

/**
 * Builds the seed client on the app's own transport and token handling. Throws
 * unless the configured store is exactly the one the seed is allowed to touch.
 */
export function createSeedClient(
  config: ShopifyConfig,
  seedAllowedStore: string | undefined,
  transport?: typeof fetch,
  now?: () => number,
  options?: ShopifyClientOptions,
): SeedClient {
  if (!seedAllowedStore) throw new SeedGuardError("SEED_ALLOWED_STORE is not set");
  if (config.storeDomain !== seedAllowedStore) {
    throw new SeedGuardError("SHOPIFY_STORE_DOMAIN does not equal SEED_ALLOWED_STORE");
  }
  return createSeedClientFrom(createShopifyClient(config, transport, now, options));
}
