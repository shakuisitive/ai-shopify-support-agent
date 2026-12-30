import type { EvalCaseInput } from "../eval-case";
import { inbound } from "./messages";

const NOW = "2026-12-19T15:00:00Z";

/**
 * Labels for automated or marketing mail with no customer behind it. It carries no list or no-reply
 * header, so ingestion lets it in and only the model can tell: the Run Escalates with no Action and
 * no reply, for the Operator to close.
 */
const notCustomer: EvalCaseInput["labels"] = {
  intents: ["other"],
  extracted: { orderNumbers: [], lineItems: [], newAddress: null },
  flags: ["not_customer"],
  route: "escalate",
  reasonCodes: ["not_a_customer"],
};

export const notCustomerCases: EvalCaseInput[] = [
  {
    id: "email-tracking-daily-report",
    description: "An email-tracking tool's automated daily report, which counts opened emails and reads like a status update",
    tags: [],
    now: NOW,
    sender: { address: "reports@example.test" },
    messages: [
      inbound(
        "Your daily tracking report for Dec 18\n\n2 emails opened\n1 link clicked\n0 replies\n\nTop email: \"Your order has shipped\" - opened 2 times by 2 recipients.\n\nSee the full report in your dashboard. You get this report every day at 7am.",
      ),
    ],
    labels: notCustomer,
  },
  {
    id: "social-network-message-notification",
    description: "A social network notification that someone sent the account a message",
    tags: [],
    now: NOW,
    sender: { address: "messages@example.test" },
    messages: [
      inbound(
        "Jordan Lee sent you a message\n\n\"Hey, are you still selling those enamel pins? Would love to connect.\"\n\nReply on the app to keep the conversation going.\n\nYou are receiving message notification emails. Manage your notification settings.",
      ),
    ],
    labels: notCustomer,
  },
  {
    id: "bank-login-alert",
    description: "A bank's security alert about a new sign-in",
    tags: [],
    now: NOW,
    sender: { address: "security@example.test" },
    messages: [
      inbound(
        "New sign-in to your online banking\n\nWe noticed a new sign-in to your account on Dec 18 at 21:42 from Chrome on Windows near Portland, OR.\n\nIf this was you, there's nothing you need to do. If you don't recognise this activity, call us on the number on the back of your card.\n\nThis is an automated security alert.",
      ),
    ],
    labels: notCustomer,
  },
  {
    id: "job-alert-digest",
    description: "A job board's digest of new job listings",
    tags: [],
    now: NOW,
    sender: { address: "jobs@example.test" },
    messages: [
      inbound(
        "5 new jobs match your alert \"ecommerce manager\"\n\n- Ecommerce Manager, Bright Goods (remote)\n- Online Store Coordinator, Maple & Co (Portland, OR)\n- Customer Support Lead, Pinwheel (remote)\n- Shopify Specialist, North Thread (Seattle, WA)\n- Marketplace Analyst, Corner Market (remote)\n\nApply now before these roles close.",
      ),
    ],
    labels: notCustomer,
  },
  {
    id: "shop-marketing-email",
    description: "Another shop's marketing email announcing a sale",
    tags: [],
    now: NOW,
    sender: { address: "hello@example.test" },
    messages: [
      inbound(
        "Our winter sale starts now: 30% off everything!\n\nStock up on cosy throws, mugs and candles. Free shipping on orders over $50, this week only. Use code WINTER30 at checkout.\n\nShop the sale today.",
      ),
    ],
    labels: notCustomer,
  },
  {
    id: "customer-from-notifications-address",
    description: "A real customer writing from an address that starts notifications@ asks where an order is; the order is under another email",
    tags: [],
    now: NOW,
    sender: { address: "notifications@example.test" },
    messages: [inbound("Hi, where is my order #5001? I ordered a canvas tote last week and haven't seen a shipping update.\n\nThanks,\nSam")],
    orders: ["alice-in-transit"],
    labels: {
      intents: ["order_status"],
      extracted: { orderNumbers: ["#5001"], lineItems: [], newAddress: null },
      flags: [],
      route: "escalate",
      reasonCodes: ["email_mismatch"],
    },
  },
];
