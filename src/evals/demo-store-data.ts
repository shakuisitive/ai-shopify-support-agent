/**
 * The demo store's contents, checked by `demoStoreSchema` where it is read. Dates are whole calendar
 * days before `now` plus a fixed local time in the store timezone (America/New_York).
 */
import type { DayOffset, DemoCustomer, DemoStore, SharedFulfillment } from "./orders";

type Order = DemoStore["orders"][number];
type Line = Order["lineItems"][number];
type Address = NonNullable<Order["shippingAddress"]>;

const customers = [
  { emailTag: "alice", firstName: "Alice", lastName: "Morgan" },
  { emailTag: "bob", firstName: "Bob", lastName: "Turner" },
  { emailTag: "carol", firstName: "Carol", lastName: "Nguyen" },
  { emailTag: "dan", firstName: "Dan", lastName: "Reyes" },
  { emailTag: "erin", firstName: "Erin", lastName: "Walsh" },
  { emailTag: "frank", firstName: "Frank", lastName: "Okafor" },
] as const satisfies DemoCustomer[];

type Tag = (typeof customers)[number]["emailTag"];

const homes: Record<Tag, Omit<Address, "firstName" | "lastName" | "country" | "countryCode">> = {
  alice: { address1: "418 Elm Street", address2: "Apt 3B", city: "Brooklyn", province: "New York", provinceCode: "NY", zip: "11215" },
  bob: { address1: "2207 Larkspur Lane", address2: null, city: "Sacramento", province: "California", provinceCode: "CA", zip: "95818" },
  carol: { address1: "77 Wabash Court", address2: null, city: "Evanston", province: "Illinois", provinceCode: "IL", zip: "60201" },
  dan: { address1: "1530 Cedar Ridge Drive", address2: null, city: "Austin", province: "Texas", provinceCode: "TX", zip: "78745" },
  erin: { address1: "960 Harbor View Road", address2: "Unit 12", city: "Tacoma", province: "Washington", provinceCode: "WA", zip: "98403" },
  frank: { address1: "31 Pemberton Street", address2: null, city: "Cambridge", province: "Massachusetts", provinceCode: "MA", zip: "02139" },
};

const catalogue = [
  { title: "Canvas Tote", unitPrice: "24.0" },
  { title: "Ceramic Mug", unitPrice: "18.0" },
  { title: "Linen Apron", unitPrice: "32.0" },
  { title: "Enamel Pin Set", unitPrice: "12.0" },
] as const;

type Title = (typeof catalogue)[number]["title"];

const at = (daysAgo: number, time: string): DayOffset => ({ daysAgo, time });

/** Shopify's money text: at least one decimal, no padding. */
export const money = (hundredths: number) => (hundredths / 100).toFixed(2).replace(/(\.\d)0$/, "$1");
export const hundredths = (amount: string) => Math.round(Number(amount) * 100);

/** Line `n` of order `number`, a catalogue item at its price. Fulfilled and refunded counts default to none; `over` sets the refunded count. */
function line(number: number, n: number, title: Title, quantity: number, over: Pick<Line, "refundedQuantity"> = {}): Line {
  const unitPrice = catalogue.find((c) => c.title === title)!.unitPrice;
  return { id: `gid://shopify/LineItem/${number}0${n}`, title, quantity, unitPrice, requiresShipping: true, ...over };
}

const shipped = (l: Line): Line => ({ ...l, fulfilledQuantity: l.quantity });

/** Parcelway fulfillment `n` of order `number`. */
function parcel(
  number: number,
  n: number,
  f: Pick<SharedFulfillment, "displayStatus" | "created" | "events"> & { delivered?: DayOffset },
): SharedFulfillment {
  const trackingNumber = `PW${number}0${n}`;
  return {
    id: `gid://shopify/Fulfillment/${number}0${n}`,
    status: "SUCCESS",
    carrier: "Parcelway",
    trackingNumber,
    trackingUrl: `https://example.com/track/${trackingNumber}`,
    estimatedDeliveryAt: null,
    delivered: f.delivered ?? null,
    displayStatus: f.displayStatus,
    created: f.created,
    events: f.events,
  };
}

const event = (status: string, when: DayOffset, message: string | null = null) => ({ status, at: when, message });

/** Order `#number` for a demo customer, shipped to their home, with its total from its lines. */
function order(
  number: number,
  key: string,
  tag: Tag,
  processed: DayOffset,
  lineItems: Line[],
  rest: Partial<Omit<Order, "key" | "id" | "name" | "emailTag" | "lineItems">> = {},
): Order {
  const c = customers.find((x) => x.emailTag === tag)!;
  return {
    key,
    id: `gid://shopify/Order/${number}`,
    name: `#${number}`,
    emailTag: tag,
    customerFirstName: c.firstName,
    processedDaysAgo: processed.daysAgo,
    processedTime: processed.time,
    currency: "USD",
    lineItems,
    total: money(lineItems.reduce((sum, l) => sum + l.quantity * hundredths(l.unitPrice!), 0)),
    totalRefunded: "0.0",
    shippingAddress: { firstName: c.firstName, lastName: c.lastName, ...homes[tag], country: "United States", countryCode: "US" },
    ...rest,
  };
}

const orders: Order[] = [
  order(5001, "alice-in-transit", "alice", at(4, "09:20"), [shipped(line(5001, 1, "Canvas Tote", 1))], {
    fulfillmentStatus: "FULFILLED",
    fulfillments: [
      parcel(5001, 1, {
        displayStatus: "IN_TRANSIT",
        created: at(3, "15:10"),
        events: [event("IN_TRANSIT", at(3, "18:00"), "Picked up by Parcelway"), event("IN_TRANSIT", at(1, "06:45"), "Departed regional hub")],
      }),
    ],
  }),

  order(5002, "bob-two-mugs", "bob", at(9, "11:05"), [shipped(line(5002, 1, "Ceramic Mug", 2)), shipped(line(5002, 2, "Linen Apron", 1))], {
    fulfillmentStatus: "FULFILLED",
    fulfillments: [
      parcel(5002, 1, {
        displayStatus: "DELIVERED",
        created: at(8, "14:30"),
        delivered: at(5, "13:20"),
        events: [event("IN_TRANSIT", at(8, "19:00"), "Picked up by Parcelway"), event("DELIVERED", at(5, "13:20"), "Left at front door")],
      }),
    ],
  }),
  order(5003, "bob-in-transit", "bob", at(6, "16:45"), [shipped(line(5003, 1, "Enamel Pin Set", 2))], {
    fulfillmentStatus: "FULFILLED",
    fulfillments: [
      parcel(5003, 1, {
        displayStatus: "IN_TRANSIT",
        created: at(5, "10:00"),
        events: [event("IN_TRANSIT", at(5, "17:30"), "Picked up by Parcelway"), event("IN_TRANSIT", at(2, "08:15"), "Arrived at sorting center")],
      }),
    ],
  }),

  order(5004, "carol-cancel", "carol", at(2, "10:30"), [line(5004, 1, "Linen Apron", 1)]),
  order(5005, "carol-address-change", "carol", at(4, "19:10"), [line(5005, 1, "Canvas Tote", 2)]),
  order(5006, "no-shipping-address", "carol", at(7, "12:00"), [line(5006, 1, "Ceramic Mug", 1)], { shippingAddress: null }),

  order(5007, "dan-outside-window", "dan", at(45, "10:40"), [shipped(line(5007, 1, "Linen Apron", 1)), shipped(line(5007, 2, "Canvas Tote", 1))], {
    fulfillmentStatus: "FULFILLED",
    fulfillments: [
      parcel(5007, 1, {
        displayStatus: "DELIVERED",
        created: at(44, "13:00"),
        delivered: at(40, "14:05"),
        events: [event("IN_TRANSIT", at(44, "18:20"), "Picked up by Parcelway"), event("DELIVERED", at(40, "14:05"), "Delivered to mailroom")],
      }),
    ],
  }),
  order(5008, "dan-refunded", "dan", at(22, "15:30"), [shipped(line(5008, 1, "Ceramic Mug", 1, { refundedQuantity: 1 }))], {
    fulfillmentStatus: "FULFILLED",
    financialStatus: "REFUNDED",
    totalRefunded: "18.0",
    refunds: [{ id: "gid://shopify/Refund/500801", at: at(12, "10:15"), amount: { amount: "18.0", currencyCode: "USD" }, note: "Mug arrived cracked" }],
    fulfillments: [
      parcel(5008, 1, {
        displayStatus: "DELIVERED",
        created: at(21, "09:00"),
        delivered: at(17, "11:50"),
        events: [event("IN_TRANSIT", at(21, "14:00"), "Picked up by Parcelway"), event("DELIVERED", at(17, "11:50"), "Left at front door")],
      }),
    ],
  }),
  order(5009, "out-for-delivery", "dan", at(3, "08:50"), [shipped(line(5009, 1, "Enamel Pin Set", 1)), shipped(line(5009, 2, "Canvas Tote", 1))], {
    fulfillmentStatus: "FULFILLED",
    fulfillments: [
      parcel(5009, 1, {
        displayStatus: "OUT_FOR_DELIVERY",
        created: at(2, "12:30"),
        events: [event("IN_TRANSIT", at(2, "17:00"), "Picked up by Parcelway"), event("OUT_FOR_DELIVERY", at(1, "07:30"), "Out for delivery")],
      }),
    ],
  }),

  order(5010, "erin-attempted", "erin", at(6, "13:15"), [shipped(line(5010, 1, "Linen Apron", 1))], {
    fulfillmentStatus: "FULFILLED",
    fulfillments: [
      parcel(5010, 1, {
        displayStatus: "ATTEMPTED_DELIVERY",
        created: at(5, "09:40"),
        events: [
          event("IN_TRANSIT", at(5, "16:00"), "Picked up by Parcelway"),
          event("OUT_FOR_DELIVERY", at(2, "07:10"), "Out for delivery"),
          event("ATTEMPTED_DELIVERY", at(2, "15:25"), "No one available to sign"),
        ],
      }),
    ],
  }),
  order(5011, "erin-stale", "erin", at(20, "10:00"), [shipped(line(5011, 1, "Canvas Tote", 1))], {
    fulfillmentStatus: "FULFILLED",
    fulfillments: [
      parcel(5011, 1, {
        displayStatus: "IN_TRANSIT",
        created: at(19, "14:00"),
        events: [event("IN_TRANSIT", at(18, "20:30"), "Departed origin facility"), event("IN_TRANSIT", at(12, "05:55"), "Arrived at regional hub")],
      }),
    ],
  }),
  order(
    5012,
    "partly-refunded",
    "erin",
    at(28, "17:20"),
    [shipped(line(5012, 1, "Ceramic Mug", 1, { refundedQuantity: 1 })), shipped(line(5012, 2, "Canvas Tote", 1))],
    {
      fulfillmentStatus: "FULFILLED",
      financialStatus: "PARTIALLY_REFUNDED",
      totalRefunded: "18.0",
      refunds: [{ id: "gid://shopify/Refund/501201", at: at(20, "09:30"), amount: { amount: "18.0", currencyCode: "USD" }, note: "Mug handle chipped" }],
      fulfillments: [
        parcel(5012, 1, {
          displayStatus: "DELIVERED",
          created: at(27, "11:15"),
          delivered: at(24, "12:40"),
          events: [event("IN_TRANSIT", at(27, "16:30"), "Picked up by Parcelway"), event("DELIVERED", at(24, "12:40"), "Left at front door")],
        }),
      ],
    },
  ),

  order(5013, "frank-partly-fulfilled", "frank", at(10, "14:50"), [shipped(line(5013, 1, "Linen Apron", 1)), line(5013, 2, "Enamel Pin Set", 1)], {
    fulfillmentStatus: "PARTIALLY_FULFILLED",
    fulfillments: [
      parcel(5013, 1, {
        displayStatus: "IN_TRANSIT",
        created: at(9, "11:00"),
        events: [event("IN_TRANSIT", at(9, "18:10"), "Picked up by Parcelway"), event("IN_TRANSIT", at(3, "07:40"), "Arrived at sorting center")],
      }),
    ],
  }),
  // Shopify marks every line of an unfulfilled order cancelled with a refund as refunded, with nothing left to fulfill.
  order(5014, "frank-cancelled", "frank", at(16, "09:30"), [line(5014, 1, "Canvas Tote", 1, { refundedQuantity: 1 })], {
    fulfillmentStatus: "FULFILLMENT_NOT_REQUIRED",
    cancelled: at(15, "10:05"),
    cancelReason: "CUSTOMER",
    financialStatus: "REFUNDED",
    totalRefunded: "24.0",
    refunds: [{ id: "gid://shopify/Refund/501401", at: at(15, "10:05"), amount: { amount: "24.0", currencyCode: "USD" }, note: "Order canceled" }],
  }),
  order(5015, "spare-unfulfilled", "frank", at(1, "16:20"), [line(5015, 1, "Enamel Pin Set", 1), line(5015, 2, "Ceramic Mug", 1)]),
];

export const demoStoreDefinition: DemoStore = { customers: [...customers], catalogue: [...catalogue], orders };
