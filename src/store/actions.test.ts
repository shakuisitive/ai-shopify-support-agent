import { describe, expect, it } from "vitest";
import { buildCancelOrder, buildRefundOrder, buildSendReply, buildUpdateShippingAddress, serialisePayload } from "./actions";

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

// A new address with no line 2 and no province, and no recipient. The location
// fields Shopify supports are all sent, the missing ones as null.
const location = { address1: "22 New Road", city: "Springfield", zip: "00001", countryCode: "PK" };
const cleared = { address2: null, provinceCode: null };
const recipientKeys = ["firstName", "lastName", "company", "phone"];

describe("update_shipping_address builder", () => {
  const build = (a: Record<string, unknown> = address) =>
    buildUpdateShippingAddress({ actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID, address: a });

  it("sends orderUpdate with only the order id and shippingAddress", () => {
    expect(build(location)).toEqual({
      kind: "update_shipping_address",
      actionId: ACTION_ID,
      ticketId: TICKET_ID,
      orderId: ORDER_ID,
      operation: "orderUpdate",
      variables: { input: { id: ORDER_ID, shippingAddress: { ...location, ...cleared } } },
    });
  });

  it("sends line 2 and province code as explicit nulls when the new address lacks them", () => {
    const sent = build(location).variables.input.shippingAddress;
    expect(sent).toEqual({ ...location, ...cleared });
    for (const key of Object.keys(cleared)) expect(sent).toHaveProperty(key, null);
  });

  it("sends no recipient keys unless the caller provides them", () => {
    const sent = build(location).variables.input.shippingAddress;
    for (const key of recipientKeys) expect(sent).not.toHaveProperty(key);
  });

  it("sends only the recipient fields that are provided, and never null for one", () => {
    const sent = build({ ...location, firstName: "Sana", lastName: null, phone: "  " }).variables.input.shippingAddress;
    expect(sent).toEqual({ ...location, ...cleared, firstName: "Sana" });
    expect(Object.values(sent)).not.toContain(undefined);
    for (const key of ["lastName", "company", "phone"]) expect(sent).not.toHaveProperty(key);
  });

  it("treats blank location values as missing, never as empty strings", () => {
    const sent = build({ ...location, address2: "  ", provinceCode: "" }).variables.input.shippingAddress;
    expect(sent).toEqual({ ...location, ...cleared });
  });

  it("keeps optional line 2, province code, company and phone when given", () => {
    const full = { ...address, address2: "Flat 4", provinceCode: "SD", company: "Example Co", phone: "+920000000000" };
    expect(build(full).variables).toEqual({ input: { id: ORDER_ID, shippingAddress: full } });
  });

  it.each(["address1", "city", "zip", "countryCode"])(
    "rejects an address without %s",
    (field) => {
      const { [field]: _omitted, ...rest } = location as Record<string, string>;
      expect(() => build(rest)).toThrow();
      expect(() => build({ ...location, [field]: "   " })).toThrow();
    },
  );

  it("rejects a country that is not a two-letter code", () => {
    expect(() => build({ ...address, countryCode: "Pakistan" })).toThrow();
  });

  it("rejects unknown fields instead of passing them to Shopify", () => {
    expect(() => build({ ...address, email: "ana@example.com" })).toThrow();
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

describe("refund_order builder", () => {
  // Shaped like the recorded suggested refund for one Ceramic Mug (18.0 PKR).
  const preview = {
    amount: { amount: "18.0", currencyCode: "PKR" },
    refundLineItems: [{ lineItemId: "gid://shopify/LineItem/51134660903099", title: "Ceramic Mug", quantity: 1 }],
    transactions: [
      {
        kind: "SUGGESTED_REFUND" as const,
        gateway: "manual",
        amount: { amount: "18.0", currencyCode: "PKR" },
        parentId: "gid://shopify/OrderTransaction/21064239513787",
      },
    ],
  };
  const build = (p = preview) =>
    buildRefundOrder({ actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID, preview: p });

  it("sends refundCreate with the Action id as the idempotency key", () => {
    const payload = build();
    expect(payload).toMatchObject({ kind: "refund_order", operation: "refundCreate", orderId: ORDER_ID });
    expect(payload.variables.key).toBe(ACTION_ID);
  });

  it("takes lines and transactions from the preview, with no restock and notifications off", () => {
    expect(build().variables.input).toEqual({
      orderId: ORDER_ID,
      notify: false,
      note: `ticket ${TICKET_ID} action ${ACTION_ID}`,
      refundLineItems: [
        { lineItemId: "gid://shopify/LineItem/51134660903099", quantity: 1, restockType: "NO_RESTOCK" },
      ],
      transactions: [
        {
          orderId: ORDER_ID,
          parentId: "gid://shopify/OrderTransaction/21064239513787",
          kind: "REFUND",
          gateway: "manual",
          amount: "18.0",
        },
      ],
    });
  });

  it("gives identical bytes for identical input", () => {
    expect(serialisePayload(build())).toBe(serialisePayload(build(structuredClone(preview))));
  });

  it("rejects a preview that refunds nothing", () => {
    expect(() => build({ ...preview, refundLineItems: [] })).toThrow();
    expect(() => build({ ...preview, transactions: [] })).toThrow();
  });

  it("rejects a preview whose total is zero or less, which would create an empty refund", () => {
    const zero = { amount: "0.0", currencyCode: "PKR" };
    expect(() => build({ ...preview, amount: zero, transactions: [{ ...preview.transactions[0]!, amount: zero }] })).toThrow(/zero/);
    expect(() => build({ ...preview, amount: { amount: "-1.0", currencyCode: "PKR" } })).toThrow(/zero/);
  });
});

describe("cancel_order builder", () => {
  const cancel = (refund: boolean) => buildCancelOrder({ actionId: ACTION_ID, ticketId: TICKET_ID, orderId: ORDER_ID, refund });

  it("refunds to the original payment methods when the refund flag is set", () => {
    expect(cancel(true)).toEqual({
      kind: "cancel_order",
      actionId: ACTION_ID,
      ticketId: TICKET_ID,
      orderId: ORDER_ID,
      operation: "orderCancel",
      variables: {
        orderId: ORDER_ID,
        reason: "CUSTOMER",
        restock: true,
        notifyCustomer: false,
        staffNote: TICKET_ID,
        refundMethod: { originalPaymentMethodsRefund: true },
      },
    });
  });

  it("leaves refundMethod out when there is no refund, as recorded live", () => {
    const { variables } = cancel(false);
    expect(variables).toEqual({
      orderId: ORDER_ID,
      reason: "CUSTOMER",
      restock: true,
      notifyCustomer: false,
      staffNote: TICKET_ID,
    });
    expect("refundMethod" in variables).toBe(false);
  });

  it("serialises the same input to the same bytes", () => {
    expect(serialisePayload(cancel(true))).toBe(serialisePayload(cancel(true)));
    expect(serialisePayload(cancel(true))).not.toBe(serialisePayload(cancel(false)));
  });
});
