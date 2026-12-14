import { describe, expect, it } from "vitest";
import { buildSendReply, buildUpdateShippingAddress, serialisePayload } from "./actions";

const ACTION_ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const TICKET_ID = "0190a1b2-0000-7000-8000-000000000001";
const ORDER_ID = "gid://shopify/Order/19092573192379";

const address = {
  firstName: "Ana",
  lastName: "Example",
  address1: "22 New Road",
  city: "Springfield",
  zip: "00001",
  countryCode: "PK",
};

describe("send_reply builder", () => {
  it("holds the reply text only", () => {
    expect(buildSendReply({ actionId: ACTION_ID, ticketId: TICKET_ID, text: "Hello Ana" })).toEqual({
      kind: "send_reply",
      actionId: ACTION_ID,
      ticketId: TICKET_ID,
      operation: "send_reply",
      variables: { text: "Hello Ana" },
    });
  });
});

describe("update_shipping_address builder", () => {
  const build = (a: Record<string, unknown> = address) =>
    buildUpdateShippingAddress({ actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID, address: a });

  it("sends orderUpdate with only the order id and shippingAddress", () => {
    expect(build()).toEqual({
      kind: "update_shipping_address",
      actionId: ACTION_ID,
      ticketId: TICKET_ID,
      orderId: ORDER_ID,
      operation: "orderUpdate",
      variables: { input: { id: ORDER_ID, shippingAddress: address } },
    });
  });

  it("keeps optional line 2 and province when given", () => {
    const full = { ...address, address2: "Flat 4", province: "Sindh" };
    expect(build(full).variables).toEqual({ input: { id: ORDER_ID, shippingAddress: full } });
  });

  it.each(["firstName", "lastName", "address1", "city", "zip", "countryCode"])(
    "rejects an address without %s",
    (field) => {
      const { [field]: _omitted, ...rest } = address as Record<string, string>;
      expect(() => build(rest)).toThrow();
      expect(() => build({ ...address, [field]: "   " })).toThrow();
    },
  );

  it("rejects a country that is not a two-letter code", () => {
    expect(() => build({ ...address, countryCode: "Pakistan" })).toThrow();
  });

  it("rejects unknown fields instead of passing them to Shopify", () => {
    expect(() => build({ ...address, phone: "+920000000" })).toThrow();
  });
});

describe("serialisePayload", () => {
  it("gives identical bytes for identical input, whatever the key order", () => {
    const a = buildUpdateShippingAddress({
      actionId: ACTION_ID,
      ticketId: TICKET_ID,
      orderId: ORDER_ID,
      address,
    });
    const reordered = buildUpdateShippingAddress({
      actionId: ACTION_ID,
      ticketId: TICKET_ID,
      orderId: ORDER_ID,
      address: { countryCode: "PK", zip: "00001", city: "Springfield", address1: "22 New Road", lastName: "Example", firstName: "Ana" },
    });
    expect(serialisePayload(a)).toBe(serialisePayload(reordered));
  });

  it("writes keys in sorted order, to a known literal", () => {
    expect(serialisePayload(buildSendReply({ actionId: "a", ticketId: "t", text: "Hi" }))).toBe(
      '{"actionId":"a","kind":"send_reply","operation":"send_reply","ticketId":"t","variables":{"text":"Hi"}}',
    );
  });
});
