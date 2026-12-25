/**
 * The committed fake threads `npm run tickets:fixtures` loads, the same every time, for
 * screenshots, design frames and demo recordings. Customers and order numbers match the seeded demo
 * store, so a local agent run with `--match-seeded-orders` finds their orders.
 *
 * Addresses never appear here: the loader builds each one from the sender key, and the quoted
 * history a reply carries from the earlier Messages, with their real times.
 */

const MINUTE = 1;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A demo customer: the key is their first name, lowercased, as in the seeded store. */
export interface FixtureCustomer {
  key: string;
  name: string;
}

export interface FixtureMessage {
  /** A demo customer, or `store` for an Operator's reply typed in Gmail (no Action id). */
  from: FixtureCustomer | "store";
  subject: string;
  /** The new words only. A reply's quoted history is added by the loader. */
  body: string;
  /** How long before the load the Message arrived. */
  minutesAgo: number;
  /** Whether the body quotes the thread so far, like a mail client's reply. */
  quotesHistory?: boolean;
  attachmentCount?: number;
}

export interface FixtureThread {
  /** What the thread shows, for tests and readers. */
  key: string;
  messages: FixtureMessage[];
}

/** The name an Operator's replies from Gmail carry. */
export const STORE_SENDER_NAME = "Demo Store Support";

const alice = { key: "alice", name: "Alice Morgan" };
const bob = { key: "bob", name: "Bob Turner" };
const carol = { key: "carol", name: "Carol Nguyen" };
const dan = { key: "dan", name: "Dan Reyes" };
const erin = { key: "erin", name: "Erin Walsh" };
const frank = { key: "frank", name: "Frank Okafor" };
const grace = { key: "grace", name: "Grace Lindqvist" };
const henry = { key: "henry", name: "Henry Adeyemi" };

const SIGN_OFF = "Sam\nDemo Store Support";

/**
 * A forwarded carrier page, pasted whole, so the Message runs past the body cap. Built from a
 * fixed list, so it is the same every load.
 */
function forwardedTrackingPage(): string {
  const hubs = [
    "Columbus, OH sort facility",
    "Indianapolis, IN regional hub",
    "Louisville, KY air gateway",
    "Hartford, CT sort facility",
    "Worcester, MA local depot",
  ];
  const scans = ["Arrived at", "Processed at", "Departed", "In transit to next facility from"];
  const lines: string[] = [];
  for (let day = 1; day <= 9; day++) {
    for (let i = 0; i < 16; i++) {
      const hour = String(6 + i).padStart(2, "0");
      // The parcel works its way east, a hub every couple of days.
      const hub = hubs[Math.floor(((day - 1) * hubs.length) / 9)]!;
      const scan = scans[i % scans.length]!;
      lines.push(`Day ${day}, ${hour}:${i % 2 === 0 ? "05" : "40"}  ${scan} ${hub}  (PW501301)`);
    }
  }
  return [
    "---------- Forwarded message ---------",
    "From: Parcelway Tracking",
    "Subject: Your Parcelway shipment PW501301",
    "",
    "Shipment PW501301, 1 of 1 parcels. Contents as declared by the sender: Linen Apron x1.",
    "",
    "Full scan history:",
    ...lines,
    "",
    "Delivered: Left at front door, Cambridge, MA 02139.",
  ].join("\n");
}

export const FIXTURE_THREADS: readonly FixtureThread[] = [
  {
    key: "order status with a follow-up",
    messages: [
      {
        from: alice,
        subject: "Where is my Canvas Tote? Order #5001",
        body: "Hi there,\n\nI ordered a Canvas Tote four days ago (order #5001). The tracking link says it left the regional hub yesterday morning but nothing since. Can you tell me where it is?\n\nThanks,\nAlice",
        minutesAgo: 26 * HOUR,
      },
      {
        from: alice,
        subject: "Re: Where is my Canvas Tote? Order #5001",
        body: "Sorry, one more thing: it's a birthday present for Saturday. Do you think it will make it by then? If not I'll pick something up locally.\n\nAlice",
        minutesAgo: 50 * MINUTE,
        quotesHistory: true,
      },
    ],
  },
  {
    key: "refund for a damaged item, photos in a follow-up",
    messages: [
      {
        from: bob,
        subject: "Chipped mug in order #5002",
        body: "Hello,\n\nMy order #5002 arrived on Monday. The Linen Apron is great, but one of the two Ceramic Mugs has a chip on the rim, so I can't use it. Could I get a refund for that one mug? I'm happy to keep the other.\n\nBob Turner",
        minutesAgo: 5 * HOUR,
      },
      {
        from: bob,
        subject: "Re: Chipped mug in order #5002",
        body: "Here are two photos: the chip on the rim and the box it came in. The box looks fine from the outside, so I think it happened at packing.\n\nBob",
        minutesAgo: 4 * HOUR + 40 * MINUTE,
        quotesHistory: true,
        attachmentCount: 2,
      },
    ],
  },
  {
    key: "cancel an unfulfilled order",
    messages: [
      {
        from: carol,
        subject: "Please cancel order #5004",
        body: "Hi,\n\nI ordered a Linen Apron on Wednesday (#5004) and then realised my sister already bought me one for the holidays. It doesn't look like it has shipped yet. Could you cancel it and refund me?\n\nThank you,\nCarol",
        minutesAgo: 2 * HOUR,
      },
    ],
  },
  {
    key: "address change with a correction, the same customer's second open Ticket",
    messages: [
      {
        from: carol,
        subject: "New shipping address for order #5005",
        body: "Hello again,\n\nSeparate order: I'm moving this weekend, so could order #5005 (two Canvas Totes) go to my new place instead?\n\n1840 Sherman Avenue, Apt 5\nEvanston, IL 60201\n\nThanks so much,\nCarol Nguyen",
        minutesAgo: 3 * HOUR,
      },
      {
        from: carol,
        subject: "Re: New shipping address for order #5005",
        body: "Correction, sorry! It's Apt 5C, not Apt 5. Everything else is right.\n\nCarol",
        minutesAgo: 2 * HOUR + 50 * MINUTE,
        quotesHistory: true,
      },
    ],
  },
  {
    key: "refund asked for after the 30-day window",
    messages: [
      {
        from: dan,
        subject: "Refund for order #5007",
        body: "Hi,\n\nI'd like a refund on order #5007. The Linen Apron shrank a full size the first time I washed it on cold, and the Canvas Tote never really got used. I know it's been a while since it arrived; I was travelling for most of November.\n\nDan Reyes",
        minutesAgo: 90 * MINUTE,
      },
    ],
  },
  {
    key: "long thread about a parcel stuck in transit",
    messages: [
      {
        from: erin,
        subject: "Order #5011 hasn't moved",
        body: "Hi,\n\nMy Canvas Tote (order #5011) shipped almost three weeks ago and the tracking has said \"in transit\" for over a week with no new scans. Is it lost?\n\nErin",
        minutesAgo: 12 * DAY,
      },
      {
        from: "store",
        subject: "Re: Order #5011 hasn't moved",
        body: `Hi Erin,\n\nSorry about the wait. I've asked Parcelway to trace the parcel; they usually come back within two business days. I'll write as soon as I hear.\n\n${SIGN_OFF}`,
        minutesAgo: 11 * DAY + 20 * HOUR,
        quotesHistory: true,
      },
      {
        from: erin,
        subject: "Re: Order #5011 hasn't moved",
        body: "Thanks Sam. Still nothing on the tracking page today. Any news from them?\n\nErin",
        minutesAgo: 9 * DAY,
        quotesHistory: true,
      },
      {
        from: "store",
        subject: "Re: Order #5011 hasn't moved",
        body: `Hi Erin,\n\nParcelway say the parcel was mis-sorted at their Tacoma depot and should be rescanned in the next day or two. Thanks for bearing with us.\n\n${SIGN_OFF}`,
        minutesAgo: 8 * DAY + 22 * HOUR,
        quotesHistory: true,
      },
      {
        from: erin,
        subject: "Re: Order #5011 hasn't moved",
        body: "It's been three days and there's still no rescan. I'm starting to think it's gone. Could you send a replacement?\n\nErin",
        minutesAgo: 5 * DAY,
        quotesHistory: true,
      },
      {
        from: "store",
        subject: "Re: Order #5011 hasn't moved",
        body: `Hi Erin,\n\nI understand. Parcelway have opened a lost-parcel claim, which takes up to five business days. If they can't find it by then we'll sort out a replacement or a refund, whichever you prefer.\n\n${SIGN_OFF}`,
        minutesAgo: 4 * DAY + 21 * HOUR,
        quotesHistory: true,
      },
      {
        from: erin,
        subject: "Re: Order #5011 hasn't moved",
        body: "OK. A replacement please, if it comes to that. Same address in Tacoma.\n\nErin",
        minutesAgo: 4 * DAY + 18 * HOUR,
        quotesHistory: true,
      },
      {
        from: "store",
        subject: "Re: Order #5011 hasn't moved",
        body: `Noted, Erin. I'll let you know the moment the claim closes.\n\n${SIGN_OFF}`,
        minutesAgo: 4 * DAY + 2 * HOUR,
        quotesHistory: true,
      },
      {
        from: erin,
        subject: "Re: Order #5011 hasn't moved",
        body: "Hi Sam, it's been almost five business days now. Has the claim closed?\n\nErin",
        minutesAgo: 20 * HOUR,
        quotesHistory: true,
      },
      {
        from: erin,
        subject: "Re: Order #5011 hasn't moved",
        body: "Just checking in again. I'd really like the replacement to arrive before the new year if possible.\n\nErin",
        minutesAgo: 30 * MINUTE,
        quotesHistory: true,
      },
    ],
  },
  {
    key: "half an order missing, with a pasted carrier page over the body cap",
    messages: [
      {
        from: frank,
        subject: "Enamel Pin Set missing from order #5013",
        body: `Hello,\n\nOrder #5013 was a Linen Apron and an Enamel Pin Set. The apron arrived yesterday but there was no pin set in the parcel and no note about it. I've pasted the whole tracking page below in case it helps: it only ever mentions the apron. Has the pin set been sent separately?\n\nFrank Okafor\n\n${forwardedTrackingPage()}`,
        minutesAgo: 40 * MINUTE,
      },
    ],
  },
  {
    key: "policy question answered by an Operator from Gmail",
    messages: [
      {
        from: grace,
        subject: "Returns on a gift?",
        body: "Hi,\n\nI'm thinking of ordering the Linen Apron as a present for my dad. If it doesn't fit him, can he send it back? And who pays for the return postage?\n\nGrace",
        minutesAgo: 22 * HOUR,
      },
      {
        from: "store",
        subject: "Re: Returns on a gift?",
        body: `Hi Grace,\n\nYes: anything unused and in its original packaging can come back, and a refund can be requested within 30 days of delivery. Return postage is paid by the sender unless the item arrived damaged or wasn't what was ordered. Just email us first so we can confirm the return.\n\n${SIGN_OFF}`,
        minutesAgo: 19 * HOUR,
        quotesHistory: true,
      },
    ],
  },
  {
    key: "something none of the Intents cover",
    messages: [
      {
        from: henry,
        subject: "Mugs for our café",
        body: "Hello,\n\nI run a small café in Portland and love your Ceramic Mugs. Do you offer a wholesale price for around 40 of them, and could they carry our logo?\n\nBest,\nHenry Adeyemi\nThe Corner Cup",
        minutesAgo: 6 * HOUR,
      },
    ],
  },
];
