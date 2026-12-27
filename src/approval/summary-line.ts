import type { Extracted, Intent } from "../agent/result";
import type { StoredRun } from "../ledger/runs";
import { normaliseOrderNumber } from "../store/order-number";

/** The parts of a Run the summary line reads. */
export type SummaryRun = Pick<StoredRun, "intents" | "confidence" | "extracted" | "snapshot" | "outcome">;

const NEEDS_ORDER: readonly Intent[] = ["order_status", "cancel_order", "refund_request", "address_change"];

function itemsText(extracted: Extracted | null): string | null {
  const items = extracted?.lineItems ?? [];
  if (items.length === 0) return null;
  return items.map((item) => (item.quantity === null ? item.title : `${item.quantity} × ${item.title}`)).join(" and ");
}

function intentText(intent: Intent, order: string | null, extracted: Extracted | null): string {
  switch (intent) {
    case "order_status":
      return order ? `status of order ${order}` : "status of an order";
    case "cancel_order":
      return order ? `cancel order ${order}` : "cancel an order";
    case "refund_request": {
      const items = itemsText(extracted);
      const on = order ? `on order ${order}` : "on an order";
      return items ? `refund for ${items} ${on}` : `refund ${on}`;
    }
    case "address_change": {
      const city = extracted?.newAddress?.city?.trim();
      const what = city ? `new address in ${city}` : "address change";
      return order ? `${what} for order ${order}` : `${what} for an order`;
    }
    case "policy_question":
      return "an answer from the Store policy";
    case "other":
      return "something the agent doesn't handle";
  }
}

/** The order the Run read, or else the one the customer wrote, as Shopify names it ("#5002"). */
function orderName(run: SummaryRun): string | null {
  if (run.snapshot) return run.snapshot.name;
  for (const written of run.extracted?.orderNumbers ?? []) {
    const name = normaliseOrderNumber(written);
    if (name) return name;
  }
  return null;
}

/**
 * One line, written by code, saying what the customer wants: each Intent in words with its key
 * fields, joined with "and", then Classify's confidence. No confidence when Classify failed.
 */
export function summaryLine(run: SummaryRun): string {
  if (run.intents.length === 0) {
    const why = run.outcome === "classify_failed" ? "the agent couldn't read the message" : "the agent found no request";
    return `Customer wants: not known, ${why}${confidenceText(run.confidence)}`;
  }
  const order = orderName(run);
  const wants = run.intents.map((intent) => intentText(intent, order, run.extracted)).join(" and ");
  const notGiven = order === null && run.intents.some((intent) => NEEDS_ORDER.includes(intent)) ? ", order not given" : "";
  return `Customer wants: ${wants}${notGiven}${confidenceText(run.confidence)}`;
}

const confidenceText = (confidence: number | null) => (confidence === null ? "" : ` (confidence ${confidence.toFixed(2)})`);
