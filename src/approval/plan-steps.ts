import type {
  ActionKind,
  CancelOrderVariables,
  RefundOrderVariables,
  ShippingAddressInput,
  UpdateShippingAddressVariables,
} from "../store/actions";
import type { Snapshot } from "../store/snapshot";
import { addressLines, countryName, formatMoney, fullName, sumMoney } from "./card-text";

/** The parts of a stored Action the plan reads. */
export interface PlanAction {
  id: string;
  kind: ActionKind;
  seq: number;
  /** The stored payload text, exactly as `serialisePayload` wrote it. */
  payload: string;
}

/** One numbered step of the plan, in plain words written by code. The heading above the steps comes from `planHeading`. */
export interface PlanStep {
  number: number;
  actionId: string;
  kind: ActionKind;
  title: string;
  details: string[];
  /** The full address the order will have after an address change; null for any other step. */
  address: string[] | null;
  /** A change's stored payload, byte for byte, for "Show exact call"; null for the reply. */
  exactCall: string | null;
}

/** The `variables` of a stored payload, read for display; the executor sends the text itself. */
export const payloadVariables = <V>(payload: string): V => (JSON.parse(payload) as { variables: V }).variables;

function refundTitle(variables: RefundOrderVariables, snapshot: Snapshot | null): string {
  const items = variables.input.refundLineItems
    .map((line) => {
      const title = snapshot?.lineItems.find((item) => item.id === line.lineItemId)?.title ?? "an item not on the order";
      return `${title} ×${line.quantity}`;
    })
    .join(" and ");
  const total = sumMoney(variables.input.transactions.map((t) => t.amount));
  return `Refund ${items}, ${formatMoney(total, snapshot?.currency ?? "USD")}`;
}

/** Shopify merges an address update: the location fields are replaced, the recipient stays unless the change names one. */
function resultingAddress(shipping: ShippingAddressInput, snapshot: Snapshot | null): string[] {
  const old = snapshot?.shippingAddress ?? null;
  const name = fullName(shipping.firstName ?? old?.firstName, shipping.lastName ?? old?.lastName);
  const country = old?.countryCode === shipping.countryCode && old.country ? old.country : countryName(shipping.countryCode);
  return addressLines({
    name,
    company: shipping.company,
    address1: shipping.address1,
    address2: shipping.address2,
    city: shipping.city,
    provinceCode: shipping.provinceCode,
    zip: shipping.zip,
    country,
  });
}

/**
 * The Run's Actions as numbered steps in `seq` order: what each change does, in words, and the
 * reply last, sent only if the change before it succeeds.
 */
export function planSteps(actions: readonly PlanAction[], snapshot: Snapshot | null, firstName: string): PlanStep[] {
  const ordered = [...actions].sort((a, b) => a.seq - b.seq);
  let changeNumber: number | null = null;
  return ordered.map((action, i): PlanStep => {
    const number = i + 1;
    const step = { number, actionId: action.id, kind: action.kind, address: null, exactCall: action.payload };
    switch (action.kind) {
      case "send_reply":
        return {
          ...step,
          title: `Send the reply to ${firstName}`,
          details: changeNumber === null ? [] : [`Only if step ${changeNumber} succeeds`],
          exactCall: null,
        };
      case "refund_order": {
        changeNumber ??= number;
        const variables = payloadVariables<RefundOrderVariables>(action.payload);
        return { ...step, title: refundTitle(variables, snapshot), details: ["Back to the original payment method", "No restock"] };
      }
      case "cancel_order": {
        changeNumber ??= number;
        const variables = payloadVariables<CancelOrderVariables>(action.payload);
        return {
          ...step,
          title: `Cancel order ${snapshot?.name ?? variables.orderId}`,
          details: [variables.refundMethod ? "Refund the full order to the original payment method" : "No refund", "Restock items"],
        };
      }
      case "update_shipping_address": {
        changeNumber ??= number;
        const variables = payloadVariables<UpdateShippingAddressVariables>(action.payload);
        return {
          ...step,
          title: "Change the shipping address to",
          details: [],
          address: resultingAddress(variables.input.shippingAddress, snapshot),
        };
      }
    }
  });
}
