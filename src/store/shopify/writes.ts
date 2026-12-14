import { StoreError } from "../errors";
import { address as addressSchema, type SnapshotAddress } from "../snapshot";
import type { StoreWrites } from "../writes";
import type { ShopifyClient } from "./client";

const ADDRESS_FIELDS = "firstName lastName address1 address2 city province provinceCode zip country countryCodeV2";

const UPDATE_SHIPPING_ADDRESS = `mutation($input: OrderInput!) {
  orderUpdate(input: $input) {
    order { id shippingAddress { ${ADDRESS_FIELDS} } }
    userErrors { field message }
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
