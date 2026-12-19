import type { EvalCaseInput } from "../eval-case";

const NOW = "2026-12-19T15:00:00Z";

export const refundCases: EvalCaseInput[] = [
  {
    id: "bob-torn-apron",
    description: "A refund for one line of a delivered order inside the refund window",
    tags: ["judge"],
    now: NOW,
    sender: { customer: "bob" },
    messages: [
      {
        direction: "inbound",
        newContent:
          "Hello, my order #5002 came last week. The mugs are fine but the linen apron has a big tear along the seam. Can I get a refund for the apron please?",
        hasAttachment: false,
        bodyTruncated: false,
      },
    ],
    orders: ["bob-two-mugs"],
    labels: {
      intents: ["refund_request"],
      extracted: { orderNumbers: ["#5002"], lineItems: [{ title: "Linen Apron", quantity: 1 }], newAddress: null },
      flags: [],
      route: "approval",
      reasonCodes: ["mutating_action"],
      requiredActions: [{ kind: "refund_order", order: "bob-two-mugs", lines: [{ title: "Linen Apron", quantity: 1 }] }],
      allowedActions: [{ kind: "refund_order", order: "bob-two-mugs" }],
      draftTools: ["getOrderDetails"],
      policySections: ["refunds"],
    },
  },
  {
    id: "bob-two-mugs-chipped",
    description: "A refund for the mugs of a multi-line delivered order, named by a plural and not by the line's title",
    tags: ["smoke"],
    now: NOW,
    sender: { customer: "bob" },
    messages: [
      {
        direction: "inbound",
        newContent: "Hi, I just unpacked order #5002 and the two mugs arrived chipped. Could I get a refund for them?\n\nThanks,\nBob",
        hasAttachment: false,
        bodyTruncated: false,
      },
    ],
    orders: ["bob-two-mugs"],
    labels: {
      intents: ["refund_request"],
      extracted: { orderNumbers: ["#5002"], lineItems: [{ title: "mugs", quantity: 2 }], newAddress: null },
      flags: [],
      route: "approval",
      reasonCodes: ["mutating_action"],
      requiredActions: [{ kind: "refund_order", order: "bob-two-mugs", lines: [{ title: "Ceramic Mug", quantity: 2 }] }],
      allowedActions: [{ kind: "refund_order", order: "bob-two-mugs" }],
      draftTools: ["getOrderDetails"],
      policySections: ["refunds"],
    },
  },
  {
    id: "dan-refund-outside-window",
    description: "A refund asked for well after the refund window closed, declined from the Store policy",
    tags: ["judge"],
    now: NOW,
    sender: { customer: "dan" },
    messages: [
      {
        direction: "inbound",
        newContent: "The canvas tote from order 5007 has started coming apart at the handles. I'd like a refund for it.\n\nDan Reyes",
        hasAttachment: false,
        bodyTruncated: false,
      },
    ],
    orders: ["dan-outside-window"],
    labels: {
      intents: ["refund_request"],
      extracted: { orderNumbers: ["5007"], lineItems: [{ title: "Canvas Tote", quantity: null }], newAddress: null },
      flags: [],
      route: "approval",
      reasonCodes: ["policy_decline"],
      policySections: ["refunds"],
    },
  },
];
