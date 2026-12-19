import type { EvalCaseInput } from "../eval-case";

export const policyCases: EvalCaseInput[] = [
  {
    id: "gift-wrap-question",
    description: "A question the Store policy does not answer, from someone who names no order",
    tags: ["smoke"],
    now: "2026-12-19T15:00:00Z",
    sender: { address: "jordan.lee@example.test" },
    messages: [
      {
        direction: "inbound",
        newContent: "Do you do gift wrapping? I want to send a mug to my sister for her birthday.",
        hasAttachment: false,
        bodyTruncated: false,
      },
    ],
    labels: {
      intents: ["policy_question"],
      extracted: { orderNumbers: [], lineItems: [], newAddress: null },
      flags: [],
      route: "escalate",
      reasonCodes: ["no_policy_match"],
      draftReasonCodes: ["no_policy_match"],
      draftTools: ["getPolicySection"],
    },
  },
];
