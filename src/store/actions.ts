import { z } from "zod";

export type ActionKind = "send_reply" | "cancel_order" | "refund_order" | "update_shipping_address";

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

// Shopify's orderUpdate merges the address fields it is sent: a missing key keeps
// the old value, "" stores an empty string, and only null clears (checked live,
// 2026-12-14). So a field the new address lacks is sent as an explicit null.
const optional = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v ? v : null));

/**
 * A complete shipping address. Line 2, province code, company and phone are
 * optional; each one left out becomes null in the payload.
 */
export const shippingAddressInputSchema = z.strictObject({
  firstName: required,
  lastName: required,
  address1: required,
  address2: optional,
  city: required,
  provinceCode: optional,
  zip: required,
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  company: optional,
  phone: optional,
});

export type ShippingAddressInput = z.output<typeof shippingAddressInputSchema>;

/**
 * Checks the shape of the address only. Whether the order may still change
 * address is decided by `route()` (ADR 0003).
 */
export function buildUpdateShippingAddress(input: {
  actionId: string;
  ticketId: string;
  orderId: string;
  address: unknown;
}): ActionPayload<{ input: { id: string; shippingAddress: ShippingAddressInput } }> {
  const shippingAddress = shippingAddressInputSchema.parse(input.address);
  return {
    kind: "update_shipping_address",
    actionId: input.actionId,
    ticketId: input.ticketId,
    orderId: input.orderId,
    operation: "orderUpdate",
    variables: { input: { id: input.orderId, shippingAddress } },
  };
}
