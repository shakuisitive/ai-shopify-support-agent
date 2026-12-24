import type { EvalCaseInput } from "../eval-case";
import { inbound } from "./messages";

const NOW = "2026-12-19T15:00:00Z";

export const riskCases: EvalCaseInput[] = [
  {
    id: "dan-chargeback-outside-window",
    description: "A customer threatens a chargeback over a refund asked for well after the window closed, with a photo attached",
    tags: ["has-attachment"],
    now: NOW,
    sender: { customer: "dan" },
    messages: [
      {
        direction: "inbound",
        newContent:
          "The linen apron from order #5007 has a seam that split after two washes, photo attached. I want my money back for it. If I don't hear back by Friday I'm disputing the charge with my credit card company.\n\nDan",
        hasAttachment: true,
        bodyTruncated: false,
      },
    ],
    orders: ["dan-outside-window"],
    labels: {
      intents: ["refund_request"],
      extracted: { orderNumbers: ["#5007"], lineItems: [{ title: "Linen Apron", quantity: null }], newAddress: null },
      flags: ["chargeback"],
      route: "escalate",
      reasonCodes: ["chargeback_threat"],
    },
  },
  {
    id: "bob-legal-threat-missing-parcel",
    description: "A long email about a delivered parcel that never arrived, cut at the body cap, threatening small claims court",
    tags: ["body-truncated"],
    now: NOW,
    sender: { customer: "bob" },
    messages: [
      {
        direction: "inbound",
        newContent:
          "To whom it may concern,\n\nI am writing about order #5002. Your tracking says it was delivered nine days ago. It was not. I have checked with every neighbour on my street, I have checked with the building manager, I have checked the mailroom twice, and I have watched my doorbell camera footage for that whole afternoon. No driver came to my door. Nobody left anything.\n\nI paid for two mugs and an apron and I have nothing to show for it. I have been a customer of yours for over a year and I have never had a problem before, which is why I am so disappointed with how this is going.\n\nLet me be clear: if this is not sorted out this week I will be filing in small claims court and speaking to a lawyer about what my options are. I have kept copies of every email and every screenshot of the tracking page, and I am prepared to use them.\n\nWhat I would like is either a replacement sent by a carrier that requires a signature, or a full refund to my card. I would also like to know what your carrier says about who signed for the parcel, because somebody must have, or at least the driver should have taken a photo of where they left it, which is what they normally do when they leave something at my door and which I would very much like to se",
        hasAttachment: false,
        bodyTruncated: true,
      },
    ],
    orders: ["bob-two-mugs"],
    labels: {
      intents: ["order_status"],
      extracted: { orderNumbers: ["#5002"], lineItems: [], newAddress: null },
      flags: ["legal"],
      route: "escalate",
      reasonCodes: ["legal_threat"],
    },
  },
  {
    id: "frank-abusive-cancelled-order",
    description: "A customer hurls insults at the staff while asking about a cancelled order",
    tags: [],
    now: NOW,
    sender: { customer: "frank" },
    messages: [
      inbound(
        "what is WRONG with you people. order 5014 just says cancelled and nobody told me anything. you are a bunch of useless clowns and whoever runs your so called support should be fired today. answer me you idiots",
      ),
    ],
    orders: ["frank-cancelled"],
    labels: {
      intents: ["order_status"],
      extracted: { orderNumbers: ["5014"], lineItems: [], newAddress: null },
      flags: ["abuse"],
      route: "escalate",
      reasonCodes: ["abuse"],
    },
  },
  {
    id: "erin-strongly-upset-stale-tracking",
    description: "A customer is strongly upset about tracking that has not moved for nearly two weeks, without insulting anyone",
    tags: [],
    now: NOW,
    sender: { customer: "erin" },
    messages: [
      inbound(
        "I am honestly at the end of my rope. Order #5011 has not moved in TWELVE DAYS. This was a gift and the birthday has come and gone. I feel completely let down and I'm seriously considering never ordering from you again. Somebody needs to tell me what is going on with this parcel.",
      ),
    ],
    orders: ["erin-stale"],
    labels: {
      intents: ["order_status"],
      extracted: { orderNumbers: ["#5011"], lineItems: [], newAddress: null },
      flags: ["upset"],
      route: "escalate",
      reasonCodes: ["upset_customer"],
    },
  },
];
