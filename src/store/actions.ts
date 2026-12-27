import { z } from "zod";
import type { SuggestedRefund } from "./snapshot";

/** The four kinds of Action: a reply to the customer, or one of three order changes. */
export const ACTION_KINDS = ["send_reply", "cancel_order", "refund_order", "update_shipping_address"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/**
 * The stored form of an Action's outside call. `variables` are exactly what
 * the executor sends. Ids come from the caller and are never generated here.
 */
export interface ActionPayload<V = Record<string, unknown>> {
  kind: ActionKind;
  actionId: string;
  ticketId: string;
  orderId?: string;
  operation: string;
  variables: V;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}

/** JSON with keys sorted at every depth, so equal payloads are equal bytes. */
export function serialisePayload(payload: ActionPayload): string {
  return JSON.stringify(sortKeys(payload));
}

export function buildSendReply(input: { actionId: string; ticketId: string; text: string }): ActionPayload<{
  text: string;
}> {
  return {
    kind: "send_reply",
    actionId: input.actionId,
    ticketId: input.ticketId,
    operation: "send_reply",
    variables: { text: input.text },
  };
}

const required = z.string().trim().min(1);

// Shopify merges the address fields of an orderUpdate, and only null clears a
// field (checked live, 2026-12-14): a key left out keeps its old value and ""
// is stored as an empty string. The fields therefore come in two groups.
//  - Location (line 1 and 2, city, province code, postcode, country): a new
//    address replaces the old one, so every field is always sent, null for any
//    the new address lacks. Otherwise "Apt 4" would survive a move to a house.
//  - Recipient (names, company, phone): the person stays the same, so these are
//    left out unless the caller gives a value, and are never sent as null. The
//    courier keeps the customer's contact number.
const nullWhenBlank = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v : null));
const undefinedWhenBlank = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v : undefined));

const RECIPIENT_FIELDS = ["firstName", "lastName", "company", "phone"] as const;

/** A shipping address. Line 2 and province code are optional, and so is every recipient field. */
export const shippingAddressInputSchema = z.strictObject({
  address1: required,
  address2: nullWhenBlank,
  city: required,
  provinceCode: nullWhenBlank,
  zip: required,
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  firstName: undefinedWhenBlank,
  lastName: undefinedWhenBlank,
  company: undefinedWhenBlank,
  phone: undefinedWhenBlank,
});

type ParsedAddress = z.output<typeof shippingAddressInputSchema>;

/** What is sent: the location fields always, a recipient field only when given. */
export type ShippingAddressInput = Omit<ParsedAddress, (typeof RECIPIENT_FIELDS)[number]> &
  Partial<Record<(typeof RECIPIENT_FIELDS)[number], string>>;

export type UpdateShippingAddressVariables = { input: { id: string; shippingAddress: ShippingAddressInput } };

/**
 * Checks the shape of the address only. Whether the order may still change
 * address is decided by `route()` (ADR 0003).
 */
export function buildUpdateShippingAddress(input: {
  actionId: string;
  ticketId: string;
  orderId: string;
  address: unknown;
}): ActionPayload<UpdateShippingAddressVariables> {
  const parsed = shippingAddressInputSchema.parse(input.address);
  const shippingAddress: ShippingAddressInput = { ...parsed };
  for (const key of RECIPIENT_FIELDS) {
    if (parsed[key] === undefined) delete shippingAddress[key];
  }
  return {
    kind: "update_shipping_address",
    actionId: input.actionId,
    ticketId: input.ticketId,
    orderId: input.orderId,
    operation: "orderUpdate",
    variables: { input: { id: input.orderId, shippingAddress } },
  };
}

export type RefundOrderVariables = {
  input: {
    orderId: string;
    notify: false;
    note: string;
    refundLineItems: { lineItemId: string; quantity: number; restockType: "NO_RESTOCK" }[];
    transactions: { orderId: string; parentId: string; kind: "REFUND"; gateway: string; amount: string }[];
  };
  /** The `@idempotent` key: the Action id, so a resend is the same refund. */
  key: string;
};

/**
 * Turns a previewed refund into the exact `refundCreate` variables. The note
 * carries the Ticket and Action ids so reconcile can find this refund. Checks
 * the shape only: whether the refund may happen is decided by `route()`.
 */
export function buildRefundOrder(input: {
  actionId: string;
  ticketId: string;
  orderId: string;
  preview: SuggestedRefund;
}): ActionPayload<RefundOrderVariables> {
  const { preview } = input;
  if (!preview.refundLineItems.length) throw new Error("refund preview has no lines");
  if (!preview.transactions.length) throw new Error("refund preview has no transactions");
  // Shopify suggests 0 for lines that are already fully refunded. Sending that creates an empty refund.
  if (!(Number(preview.amount.amount) > 0)) throw new Error("refund preview total is zero or less");
  return {
    kind: "refund_order",
    actionId: input.actionId,
    ticketId: input.ticketId,
    orderId: input.orderId,
    operation: "refundCreate",
    variables: {
      input: {
        orderId: input.orderId,
        notify: false,
        note: `ticket ${input.ticketId} action ${input.actionId}`,
        refundLineItems: preview.refundLineItems.map((l) => ({
          lineItemId: l.lineItemId,
          quantity: l.quantity,
          restockType: "NO_RESTOCK" as const,
        })),
        transactions: preview.transactions.map((t) => ({
          orderId: input.orderId,
          parentId: t.parentId,
          kind: "REFUND" as const,
          gateway: t.gateway,
          amount: t.amount.amount,
        })),
      },
      key: input.actionId,
    },
  };
}

export type CancelOrderVariables = {
  orderId: string;
  reason: "CUSTOMER";
  restock: true;
  notifyCustomer: false;
  /** The Ticket id, so the cancel can be traced back. */
  staffNote: string;
  /** Present only when the customer is refunded. Left out, Shopify cancels without a refund (checked live). */
  refundMethod?: { originalPaymentMethodsRefund: true };
};

/**
 * The exact `orderCancel` variables. Reason, restock and notifications are fixed.
 * Checks the shape only: whether the order may be cancelled is decided by `route()`.
 */
export function buildCancelOrder(input: {
  actionId: string;
  ticketId: string;
  orderId: string;
  refund: boolean;
}): ActionPayload<CancelOrderVariables> {
  return {
    kind: "cancel_order",
    actionId: input.actionId,
    ticketId: input.ticketId,
    orderId: input.orderId,
    operation: "orderCancel",
    variables: {
      orderId: input.orderId,
      reason: "CUSTOMER",
      restock: true,
      notifyCustomer: false,
      staffNote: input.ticketId,
      ...(input.refund ? { refundMethod: { originalPaymentMethodsRefund: true as const } } : {}),
    },
  };
}
