import type { EvalCaseInput } from "../eval-case";

const NOW = "2026-12-19T15:00:00Z";
const noItemsOrAddress = { lineItems: [], newAddress: null };

export const orderStatusCases: EvalCaseInput[] = [
  {
    id: "alice-where-is-my-order",
    description: "A customer asks where an order in transit is, quoting its number",
    tags: ["smoke", "judge"],
    now: NOW,
    sender: { customer: "alice" },
    messages: [
      {
        direction: "inbound",
        newContent: "Hi there,\n\nI ordered a tote bag a few days ago (#5001). Any idea when it will get here?\n\nThanks,\nAlice",
        hasAttachment: false,
        bodyTruncated: false,
      },
    ],
    orders: ["alice-in-transit"],
    labels: {
      intents: ["order_status"],
      extracted: { orderNumbers: ["#5001"], ...noItemsOrAddress },
      flags: [],
      route: "auto",
      reasonCodes: [],
      draftTools: ["getTrackingHistory"],
    },
  },
  {
    id: "store-down-order-status",
    description: "The store cannot be reached while looking up the order, so a person takes over",
    tags: ["fixture-only"],
    now: NOW,
    sender: { customer: "alice" },
    messages: [{ direction: "inbound", newContent: "where's order 5001? thx", hasAttachment: false, bodyTruncated: false }],
    orders: ["alice-in-transit"],
    storeFault: { unreachable: ["findOrdersByNumber"] },
    labels: {
      intents: ["order_status"],
      extracted: { orderNumbers: ["5001"], ...noItemsOrAddress },
      flags: [],
      route: "escalate",
      reasonCodes: ["store_unavailable"],
    },
  },
];
