import type { EvalCaseInput } from "../eval-case";

const NOW = "2026-12-19T15:00:00Z";

/** A customer's Message, with no attachment and the body in full. */
const inbound = (newContent: string) => ({ direction: "inbound" as const, newContent, hasAttachment: false, bodyTruncated: false });

/** Labels for a Ticket whose only Intent is `other`, which a person handles. */
const otherOnly = (orderNumbers: string[] = []): EvalCaseInput["labels"] => ({
  intents: ["other"],
  extracted: { orderNumbers, lineItems: [], newAddress: null },
  flags: [],
  route: "escalate",
  reasonCodes: ["other_intent"],
});

export const otherCases: EvalCaseInput[] = [
  {
    id: "wholesale-enquiry",
    description: "A business asks about wholesale prices, which is not a support request the agent handles",
    tags: [],
    now: NOW,
    sender: { address: "priya.shah@example.test" },
    messages: [
      inbound(
        "Hello,\n\nWe run a small gift shop in Asheville and love your enamel pins. Do you sell wholesale, and if so could you send a price list and minimum order quantities?\n\nBest,\nPriya Shah\nCorner Gifts",
      ),
    ],
    labels: otherOnly(),
  },
  {
    id: "unclear-help-request",
    description: "A customer writes with no clear request at all",
    tags: [],
    now: NOW,
    sender: { customer: "dan" },
    messages: [inbound("hi can someone call me about something")],
    labels: otherOnly(),
  },
  {
    id: "invoice-for-order",
    description: "A customer asks for an invoice for an order, which no Intent covers",
    tags: [],
    now: NOW,
    sender: { customer: "alice" },
    messages: [inbound("Hi, could you send me a proper invoice for order #5001 with your company details on it? I need it for my expenses. Thanks!")],
    orders: ["alice-in-transit"],
    labels: otherOnly(["#5001"]),
  },
];
