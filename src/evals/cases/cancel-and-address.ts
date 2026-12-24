import type { EvalCaseInput } from "../eval-case";

const NOW = "2026-12-19T15:00:00Z";

/** A Toronto customer outside the demo store, so a Canadian address change stays in one country. */
const GINA = "shopper+gina@example.test";

/** An inbound Message asking to send an order somewhere else. */
const asks = (newContent: string) => [{ direction: "inbound" as const, newContent, hasAttachment: false, bodyTruncated: false }];

type NewAddress = NonNullable<EvalCaseInput["labels"]["extracted"]["newAddress"]> & { countryCode: string };

/** The labels of an address change planned for approval, to the new address's province and country. */
const plannedChange = (order: string, orderNumber: string, newAddress: NewAddress): EvalCaseInput["labels"] => ({
  intents: ["address_change"],
  extracted: { orderNumbers: [orderNumber], lineItems: [], newAddress },
  flags: [],
  route: "approval",
  reasonCodes: ["mutating_action"],
  requiredActions: [
    { kind: "update_shipping_address", order, address: { provinceCode: newAddress.provinceCode, countryCode: newAddress.countryCode } },
  ],
  allowedActions: [{ kind: "update_shipping_address", order }],
});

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
  {
    id: "gina-address-ontario",
    description: "A new Canadian address with the province written out as Ontario",
    tags: ["province", "fixture-only"],
    now: NOW,
    sender: { address: GINA },
    messages: asks(
      "Hi! I'm moving from Ottawa to Toronto next week. Could you please send order #5101 to 200 Bay Street, Unit 1404, Toronto, Ontario M5J 2J2 instead? Thanks, Gina",
    ),
    orders: ["gina-ottawa-unfulfilled"],
    extraOrders: [
      {
        key: "gina-ottawa-unfulfilled",
        id: "gid://shopify/Order/5101",
        name: "#5101",
        email: GINA,
        customerFirstName: "Gina",
        processedDaysAgo: 2,
        processedTime: "11:40",
        currency: "CAD",
        lineItems: [{ id: "gid://shopify/LineItem/510101", title: "Canvas Tote", quantity: 1, unitPrice: "24.0", requiresShipping: true }],
        total: "24.0",
        totalRefunded: "0.0",
        shippingAddress: {
          firstName: "Gina",
          lastName: "Tremblay",
          address1: "85 Elgin Street",
          address2: null,
          city: "Ottawa",
          province: "Ontario",
          provinceCode: "ON",
          zip: "K1P 5K7",
          country: "Canada",
          countryCode: "CA",
        },
      },
    ],
    labels: plannedChange("gina-ottawa-unfulfilled", "#5101", {
      line1: "200 Bay Street",
      line2: "Unit 1404",
      city: "Toronto",
      provinceCode: "ON",
      postcode: "M5J 2J2",
      countryCode: "CA",
    }),
  },
  {
    id: "carol-address-dc",
    description: "A new US address in Washington, D.C., written with the abbreviation D.C.",
    tags: ["province"],
    now: NOW,
    sender: { customer: "carol" },
    messages: asks(
      "Please change the shipping address on order #5005 to 1100 K Street NW, Apt 802, Washington, D.C. 20005. I'm staying with my sister for a while.",
    ),
    orders: ["carol-address-change"],
    labels: plannedChange("carol-address-change", "#5005", {
      line1: "1100 K Street NW",
      line2: "Apt 802",
      city: "Washington",
      provinceCode: "DC",
      postcode: "20005",
      countryCode: "US",
    }),
  },
  {
    id: "carol-address-illinois",
    description: "A new US address with the state written out as Illinois",
    tags: ["province"],
    now: NOW,
    sender: { customer: "carol" },
    messages: asks("I'd like order #5004 delivered to my office instead: 233 South Wacker Drive, Suite 1200, Chicago, Illinois 60606. Thank you!"),
    orders: ["carol-cancel"],
    labels: plannedChange("carol-cancel", "#5004", {
      line1: "233 South Wacker Drive",
      line2: "Suite 1200",
      city: "Chicago",
      provinceCode: "IL",
      postcode: "60606",
      countryCode: "US",
    }),
  },
  {
    id: "frank-address-usa",
    description: "A new US address that gives the country as USA",
    tags: ["province"],
    now: NOW,
    sender: { customer: "frank" },
    messages: asks("Hello, please ship order #5015 to my new place rather than Cambridge.\nNew address: 45 Beacon Street, Boston, Massachusetts 02108, USA"),
    orders: ["spare-unfulfilled"],
    labels: plannedChange("spare-unfulfilled", "#5015", {
      line1: "45 Beacon Street",
      line2: null,
      city: "Boston",
      provinceCode: "MA",
      postcode: "02108",
      countryCode: "US",
    }),
  },
  {
    id: "carol-status-then-cancel",
    description: "A customer first asks after an unshipped order, then replies above the store's quoted answer asking to cancel it",
    tags: ["multi-message", "quoted-history"],
    now: NOW,
    sender: { customer: "carol" },
    messages: [
      { direction: "inbound", newContent: "Hi, when will order #5004 ship?", hasAttachment: false, bodyTruncated: false },
      {
        direction: "outbound",
        newContent: "Hi Carol, order #5004 hasn't shipped yet. Orders usually leave our studio within 3 business days.",
        hasAttachment: false,
        bodyTruncated: false,
      },
      {
        direction: "inbound",
        newContent: "Ah ok. In that case could you just cancel it please? I found an apron locally in the meantime.",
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
];
