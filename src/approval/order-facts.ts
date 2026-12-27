import type { Snapshot } from "../store/snapshot";
import { addressLines, formatMoney, statusWords } from "./card-text";

export interface OrderFacts {
  facts: { label: string; value: string }[];
  /** Each line item with its quantity, and how many shipped or were refunded when any did. */
  items: string[];
  /** The shipping address as envelope lines; null when the order has none. */
  shipTo: string[] | null;
}

const day = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "short", day: "numeric" }).format(new Date(iso));

/** The Snapshot's order facts in words, for the Order tab. Dates are days in the store's time zone. */
export function orderFacts(snapshot: Snapshot, timeZone: string): OrderFacts {
  const { totals } = snapshot;
  const facts = [
    { label: "Order", value: snapshot.name },
    { label: "Placed", value: day(snapshot.processedAt, timeZone) },
    { label: "Shipping", value: statusWords(snapshot.fulfillmentStatus) },
    { label: "Payment", value: snapshot.financialStatus ? statusWords(snapshot.financialStatus) : "Not known" },
    { label: "Total", value: formatMoney(totals.orderTotal.amount, totals.orderTotal.currencyCode) },
    { label: "Refunded", value: formatMoney(totals.totalRefunded.amount, totals.totalRefunded.currencyCode) },
    { label: "Returns", value: statusWords(snapshot.returnStatus) },
  ];
  if (snapshot.cancelledAt) {
    const why = snapshot.cancelReason ? ` (${statusWords(snapshot.cancelReason)})` : "";
    facts.push({ label: "Cancelled", value: `${day(snapshot.cancelledAt, timeZone)}${why}` });
  }
  const items = snapshot.lineItems.map((item) =>
    [
      `${item.title} ×${item.quantity}`,
      item.fulfilledQuantity > 0 ? `${item.fulfilledQuantity} shipped` : null,
      item.refundedQuantity > 0 ? `${item.refundedQuantity} refunded` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  const address = snapshot.shippingAddress;
  const shipTo = address
    ? addressLines({
        name: [address.firstName, address.lastName].filter(Boolean).join(" "),
        address1: address.address1,
        address2: address.address2,
        city: address.city,
        provinceCode: address.provinceCode,
        zip: address.zip,
        country: address.country,
      })
    : null;
  return { facts, items, shipTo };
}
