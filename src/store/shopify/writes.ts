import { StoreError } from "../errors";
import { address as addressSchema, type Money, type SnapshotAddress, type SnapshotRefund } from "../snapshot";
import type { StoreWrites } from "../writes";
import type { ShopifyClient } from "./client";

const ADDRESS_FIELDS = "firstName lastName address1 address2 city province provinceCode zip country countryCodeV2";

const UPDATE_SHIPPING_ADDRESS = `mutation($input: OrderInput!) {
  orderUpdate(input: $input) {
    order { id shippingAddress { ${ADDRESS_FIELDS} } }
    userErrors { field message }
  }
}`;

const CANCEL_ORDER = `mutation cancel($orderId: ID!, $reason: OrderCancelReason!, $restock: Boolean!, $notifyCustomer: Boolean, $staffNote: String, $refundMethod: OrderCancelRefundMethodInput) {
  orderCancel(orderId: $orderId, reason: $reason, restock: $restock, notifyCustomer: $notifyCustomer, staffNote: $staffNote, refundMethod: $refundMethod) {
    job { id done }
    orderCancelUserErrors { field message code }
  }
}`;

const READ_JOB = `query($id: ID!) {
  job(id: $id) { id done }
}`;

const READ_CANCEL_STATE = `query($id: ID!) {
  order(id: $id) { cancelledAt }
}`;

const CREATE_REFUND = `mutation refund($input: RefundInput!, $key: String!) {
  refundCreate(input: $input) @idempotent(key: $key) {
    refund { id }
    userErrors { field message }
  }
}`;

const READ_REFUNDS = `query($id: ID!) {
  order(id: $id) {
    refunds { id createdAt note totalRefundedSet { shopMoney { amount currencyCode } } }
  }
}`;

const READ_SHIPPING_ADDRESS = `query($id: ID!) {
  order(id: $id) {
    shippingAddress { ${ADDRESS_FIELDS} }
  }
}`;

interface AddressNode {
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
}

export function createShopifyWrites(client: ShopifyClient): StoreWrites {
  return {
    async startCancel(payload) {
      const data = await client.write<{
        orderCancel: {
          job: { id: string } | null;
          orderCancelUserErrors: { field: string[] | null; message: string; code: string | null }[];
        } | null;
      }>(CANCEL_ORDER, payload.variables);
      const errors = data.orderCancel?.orderCancelUserErrors ?? [];
      if (errors.length) {
        throw new StoreError({
          kind: "user_error",
          errors: errors.map((e) => ({ message: e.message, field: e.field, code: e.code })),
        });
      }
      const job = data.orderCancel?.job;
      // The cancel started only if Shopify gave a job. A reply without one is unclear.
      if (!job) throw new StoreError({ kind: "unclear", message: "response carried no cancel job" });
      return job.id;
    },

    async pollJob(jobId) {
      const data = await client.read<{ job: { done: boolean } | null }>(READ_JOB, { id: jobId });
      if (!data.job) throw new StoreError({ kind: "not_found", what: "job" });
      return { done: data.job.done };
    },

    async readCancelState(orderId) {
      const data = await client.read<{ order: { cancelledAt: string | null } | null }>(READ_CANCEL_STATE, { id: orderId });
      if (!data.order) throw new StoreError({ kind: "not_found", what: "order" });
      return { cancelledAt: data.order.cancelledAt };
    },

    async updateShippingAddress(payload) {
      const data = await client.write<{
        orderUpdate: { userErrors: { field: string[] | null; message: string }[] } | null;
      }>(UPDATE_SHIPPING_ADDRESS, payload.variables);
      const errors = data.orderUpdate?.userErrors ?? [];
      if (errors.length) {
        throw new StoreError({
          kind: "user_error",
          errors: errors.map((e) => ({ message: e.message, field: e.field })),
        });
      }
      // The write ran only if Shopify says so. A reply without the result is unclear.
      if (!data.orderUpdate) throw new StoreError({ kind: "unclear", message: "response carried no orderUpdate result" });
    },

    async createRefund(payload) {
      const data = await client.write<{
        refundCreate: {
          refund: { id: string } | null;
          userErrors: { field: string[] | null; message: string }[];
        } | null;
      }>(CREATE_REFUND, payload.variables);
      const errors = data.refundCreate?.userErrors ?? [];
      if (errors.length) {
        throw new StoreError({
          kind: "user_error",
          errors: errors.map((e) => ({ message: e.message, field: e.field })),
        });
      }
      const refund = data.refundCreate?.refund;
      // The refund exists only if Shopify says so. A reply without it is unclear.
      if (!refund) throw new StoreError({ kind: "unclear", message: "response carried no refund" });
      return { refundId: refund.id };
    },

    async findRefundsByNote(orderId, actionId): Promise<SnapshotRefund[]> {
      const data = await client.read<{
        order: {
          refunds: {
            id: string;
            createdAt: string;
            note: string | null;
            totalRefundedSet: { shopMoney: Money };
          }[];
        } | null;
      }>(READ_REFUNDS, { id: orderId });
      if (!data.order) throw new StoreError({ kind: "not_found", what: "order" });
      return data.order.refunds
        .filter((r) => r.note?.includes(actionId))
        .map((r) => ({
          id: r.id,
          createdAt: r.createdAt,
          amount: r.totalRefundedSet.shopMoney,
          note: r.note,
        }));
    },

    async readShippingAddress(orderId): Promise<SnapshotAddress | null> {
      const data = await client.read<{ order: { shippingAddress: AddressNode | null } | null }>(
        READ_SHIPPING_ADDRESS,
        { id: orderId },
      );
      if (!data.order) throw new StoreError({ kind: "not_found", what: "order" });
      const a = data.order.shippingAddress;
      if (!a) return null;
      // Named one by one: the node may carry fields the Snapshot address does not hold.
      return addressSchema.parse({
        firstName: a.firstName,
        lastName: a.lastName,
        address1: a.address1,
        address2: a.address2,
        city: a.city,
        province: a.province,
        provinceCode: a.provinceCode,
        zip: a.zip,
        country: a.country,
        countryCode: a.countryCodeV2,
      });
    },
  };
}
