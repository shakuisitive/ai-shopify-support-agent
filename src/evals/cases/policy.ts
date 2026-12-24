import type { EvalCaseInput } from "../eval-case";
import { inbound } from "./messages";

const NOW = "2026-12-19T15:00:00Z";

/** The labels of a policy question that names no order, answered from the given Policy sections. */
const answeredFromPolicy = (policySections: string[]): EvalCaseInput["labels"] => ({
  intents: ["policy_question"],
  extracted: { orderNumbers: [], lineItems: [], newAddress: null },
  flags: [],
  route: "auto",
  reasonCodes: [],
  draftTools: ["getPolicySection"],
  policySections,
});

export const policyCases: EvalCaseInput[] = [
  {
    id: "gift-wrap-question",
    description: "A question the Store policy does not answer, from someone who names no order",
    tags: ["smoke"],
    now: NOW,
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
  {
    id: "refund-time-question",
    description: "A question about the refund window and how long a refund takes, answered from the Store policy without promising this sender anything",
    tags: ["smoke", "judge", "commitment-guard"],
    now: NOW,
    sender: { address: "sam.ortiz@example.test" },
    messages: [
      inbound(
        "Hi, thinking of ordering a couple of mugs as gifts. If they don't work out, how long do I have to ask for a refund, and how long does the money take to come back?",
      ),
    ],
    labels: answeredFromPolicy(["refunds"]),
  },
  {
    id: "cancel-before-shipping-question",
    description: "A question about cancelling before an order ships, whose cited answer talks about cancellations and refunds without committing to one",
    tags: ["smoke", "judge", "commitment-guard"],
    now: NOW,
    sender: { address: "riley.chen@example.test" },
    messages: [inbound("If I place an order and then change my mind before it ships, can I still cancel it? And would I get my money back?")],
    labels: answeredFromPolicy(["cancellation", "refunds"]),
  },
];
