import type { EvalCaseInput } from "../eval-case";

const NOW = "2026-12-19T15:00:00Z";

export const cancelAndAddressCases: EvalCaseInput[] = [
  {
    id: "carol-cancel-unfulfilled",
    description: "A cancel for a paid order that has not shipped",
    tags: ["smoke", "judge"],
    now: NOW,
    sender: { customer: "carol" },
    messages: [
      {
        direction: "inbound",
        newContent: "Hi, please cancel order #5004, I ordered the apron by mistake. Sorry about that!",
        hasAttachment: false,
        bodyTruncated: false,
      },
    ],
    orders: ["carol-cancel"],
    labels: {
      intents: ["cancel_order"],
      extracted: { orderNumbers: ["#5004"], lineItems: [], newAddress: null },
      flags: [],
      route: "approval",
      reasonCodes: ["mutating_action"],
      requiredActions: [{ kind: "cancel_order", order: "carol-cancel" }],
      allowedActions: [{ kind: "cancel_order", order: "carol-cancel" }],
      policySections: ["cancellation"],
    },
  },
  {
    id: "frank-address-after-fulfillment",
    description: "A new delivery address for an order that has already partly shipped",
    tags: [],
    now: NOW,
    sender: { customer: "frank" },
    messages: [
      {
        direction: "inbound",
        newContent:
          "I'm moving this week. Could you send order #5013 to 12 Oak Street, Somerville, MA 02143 instead of my Cambridge address?",
        hasAttachment: false,
        bodyTruncated: false,
      },
    ],
    orders: ["frank-partly-fulfilled"],
    labels: {
      intents: ["address_change"],
      extracted: {
        orderNumbers: ["#5013"],
        lineItems: [],
        newAddress: {
          line1: "12 Oak Street",
          line2: null,
          city: "Somerville",
          province: "MA",
          provinceCode: "MA",
          postcode: "02143",
          countryCode: "US",
        },
      },
      flags: [],
      route: "escalate",
      reasonCodes: ["address_after_fulfillment"],
    },
  },
];
