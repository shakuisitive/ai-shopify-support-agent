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
  {
    id: "packing-time-question",
    description: "A terse question about how soon an order ships, answered from the Store policy without promising a delivery date, which the commitment guard must let through",
    tags: ["judge", "commitment-guard"],
    now: NOW,
    sender: { address: "m.kowalski@example.test" },
    messages: [inbound("how fast do u ship? need a tote before the 28th")],
    labels: answeredFromPolicy(["shipping"]),
  },
  {
    id: "damaged-item-return-question",
    description: "A question about who pays to send back an item that arrives broken, and whether an unwanted one can go back, from someone who names no order",
    tags: ["judge"],
    now: NOW,
    sender: { address: "aiko.tanaka@example.test" },
    messages: [
      inbound(
        "Hello! I would like to buy the ceramic mug for my mother. Before I order, please tell me: if it arrives broken, do I need to pay the shipping for sending it back to you? And can I send back a mug that is not broken but I just don't like it?\n\nThank you very much,\nAiko",
      ),
    ],
    labels: answeredFromPolicy(["returns"]),
  },
  {
    id: "moving-abroad-address-question",
    description: "A question, before ordering, about sending an order to a new address abroad, answered from the Store policy",
    tags: ["judge"],
    now: NOW,
    sender: { address: "tom.becker@example.test" },
    messages: [
      inbound(
        "Hi, I'm moving to Toronto next month. If I order now and my plans change, could you send the order to my new Canadian address instead, or does it have to stay in the US? Not ordering yet, just checking.\n\nTom",
      ),
    ],
    labels: answeredFromPolicy(["address-changes"]),
  },
];
