/**
 * Shared orders definition: the orders the fake store serves and the seed writes to the dev store.
 * Same import path, one copy only.
 */
import { z } from "zod";
import { agentConfig } from "../agent/config";
import { address, fulfillment, money } from "../store/snapshot";
import { policyConfig } from "../store/policy/config";
import { demoStoreDefinition } from "./demo-store-data";

/** Wall-clock time of day, `HH:mm` or `HH:mm:ss`. */
const timeOfDay = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/);

/**
 * A moment as whole calendar days before the fake store's fixed `now`, counted in the store timezone.
 * The time of day is that of `now` unless `time` (`HH:mm` or `HH:mm:ss`, store timezone) is given.
 */
const dayOffset = z.strictObject({
  daysAgo: z.number().int().nonnegative(),
  time: timeOfDay.optional(),
});

const sharedFulfillment = fulfillment.omit({ createdAt: true, deliveredAt: true, events: true }).extend({
  created: dayOffset,
  delivered: dayOffset.nullable().optional(),
  events: z.array(z.strictObject({ status: z.string(), at: dayOffset, message: z.string().nullable() })),
});

const sharedRefund = z.strictObject({ id: z.string(), at: dayOffset, amount: money, note: z.string().nullable() });

const orderFields = z.strictObject({
  /** Stable key of a demo store order. The seed tags the order it creates `seed:<key>`. */
  key: z.string().regex(/^[a-z0-9-]+$/).optional(),
  id: z.string(),
  name: z.string(),
  customerFirstName: z.string(),
  /** Calendar days before the fake store's `now`, in the store timezone. */
  processedDaysAgo: z.number().int().nonnegative(),
  /** Wall-clock time of `processedAt`, store timezone. Defaults to the time of `now`. */
  processedTime: timeOfDay.optional(),
  currency: z.string(),
  /** Fulfilled, refunded and unfulfilled counts default to none, none and the whole quantity. */
  lineItems: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      quantity: z.number().int(),
      fulfilledQuantity: z.number().int().optional(),
      refundedQuantity: z.number().int().optional(),
      unfulfilledQuantity: z.number().int().optional(),
      /** Price of one unit, as a decimal string. Needed only to preview a refund. Defaults to an even share of the total. */
      unitPrice: z.string().optional(),
      /** Whether the line ships. A demo store line must, or its order could never get tracking. */
      requiresShipping: z.boolean().optional(),
    }),
  ),
  total: z.string(),
  totalRefunded: z.string(),
  /** Statuses use Shopify's values. Defaults: UNFULFILLED, PAID, NO_RETURN. */
  fulfillmentStatus: z.string().optional(),
  financialStatus: z.string().nullable().optional(),
  returnStatus: z.string().optional(),
  /** When the order was cancelled. Not cancelled when absent or null. */
  cancelled: dayOffset.nullable().optional(),
  cancelReason: z.string().nullable().optional(),
  refunds: z.array(sharedRefund).optional(),
  shippingAddress: address.nullable().optional(),
  fulfillments: z.array(sharedFulfillment).optional(),
});

/**
 * One order. A demo customer's order names the customer by `emailTag` only, so no real address is
 * ever committed; each place that needs an address resolves the tag itself. An order that exists only
 * in tests or recorded fixtures gives its `email` outright. Exactly one of the two.
 */
export const sharedOrderSchema = z.xor([
  orderFields.extend({ emailTag: z.string().regex(/^[a-z0-9-]+$/), email: z.never().optional() }),
  orderFields.extend({ email: z.string().min(1), emailTag: z.never().optional() }),
]);

export type DayOffset = z.infer<typeof dayOffset>;
export type SharedFulfillment = z.infer<typeof sharedFulfillment>;
export type SharedRefund = z.infer<typeof sharedRefund>;
export type SharedOrder = z.infer<typeof sharedOrderSchema>;
/** An order that gives its email outright: a test-only or fixture-only order, or a resolved one. */
export type EmailedOrder = Extract<SharedOrder, { email: string }>;

/** The stand-in address evals and the fake store use for a demo customer's tag. */
export function evalEmailForTag(tag: string): string {
  return `shopper+${tag}@example.test`;
}

/** An order's customer address as evals and the fake store see it. */
export function evalEmailOf(order: SharedOrder): string {
  return order.emailTag !== undefined ? evalEmailForTag(order.emailTag) : order.email;
}


/** US state and DC codes with the names Shopify returns for them. */
const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado",
  CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky",
  LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

const CARRIER = "Parcelway";
const MINUTES_PER_DAY = 24 * 60;
/**
 * Least wall-clock gap between two orders of one customer. A DST change between them can take an
 * hour off the real gap, so 25 wall-clock hours keep them at least 24 real hours apart at any `now`.
 */
const MIN_ORDER_GAP_MINUTES = 25 * 60;

/** A date with its fixed local time, as minutes on the store's wall clock relative to `now`'s midnight. */
type TimedOffset = { daysAgo: number; time: string };
const wallMinutes = ({ daysAgo, time }: TimedOffset): number => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  return -daysAgo * MINUTES_PER_DAY + h * 60 + m;
};
const latest = (offsets: TimedOffset[]): TimedOffset | undefined =>
  offsets.reduce<TimedOffset | undefined>((a, b) => (a === undefined || wallMinutes(b) > wallMinutes(a) ? b : a), undefined);
const hasTime = (o: DayOffset): o is TimedOffset => o.time !== undefined;

const demoCustomer = z.strictObject({
  emailTag: z.string().regex(/^[a-z0-9-]+$/),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
});

const catalogueItem = z.strictObject({ title: z.string().min(1), unitPrice: z.string() });

/** A demo store order: a stable key and a demo customer's tag. The dates rule asks for a fixed local time on every date. */
const demoOrder = orderFields.extend({
  key: z.string().regex(/^[a-z0-9-]+$/),
  emailTag: z.string().regex(/^[a-z0-9-]+$/),
});

type DemoOrder = z.infer<typeof demoOrder>;
type Issue = (message: string) => void;

/** Every date of an order with what it is, for the rules that read dates. */
function datesOf(o: DemoOrder): { what: string; offset: DayOffset }[] {
  return [
    { what: "processedAt", offset: { daysAgo: o.processedDaysAgo, time: o.processedTime } },
    ...(o.cancelled ? [{ what: "cancelledAt", offset: o.cancelled }] : []),
    ...(o.refunds ?? []).map((r) => ({ what: `refund ${r.id}`, offset: r.at })),
    ...(o.fulfillments ?? []).flatMap((f) => [
      { what: `fulfillment ${f.id} createdAt`, offset: f.created },
      ...(f.delivered ? [{ what: `fulfillment ${f.id} deliveredAt`, offset: f.delivered }] : []),
      ...f.events.map((e) => ({ what: `fulfillment ${f.id} ${e.status} event`, offset: e.at })),
    ]),
  ];
}

function checkDates(o: DemoOrder, issue: Issue): void {
  for (const { what, offset } of datesOf(o)) {
    if (!hasTime(offset)) issue(`${o.key}: ${what} needs a fixed local time`);
  }
  for (const f of o.fulfillments ?? []) {
    if (f.estimatedDeliveryAt !== null) issue(`${o.key}: fulfillment ${f.id} estimatedDeliveryAt is not a day offset with a fixed local time`);
  }
}

/** No seeded order sits within one day of a window edge, so its outcome cannot flip with the clock. */
function checkWindowEdges(o: DemoOrder, issue: Issue): void {
  const nearEdge = (daysAgo: number, edge: number) => Math.abs(daysAgo - edge) <= 1;
  if (nearEdge(o.processedDaysAgo, agentConfig.orderLookupWindowDays)) {
    issue(`${o.key}: processed within one day of the ${agentConfig.orderLookupWindowDays}-day lookup window's edge`);
  }
  for (const f of o.fulfillments ?? []) {
    const timed = f.events.map((e) => e.at).filter(hasTime);
    const deliveredEvent = latest(f.events.filter((e) => e.status === "DELIVERED").map((e) => e.at).filter(hasTime));
    const delivery = f.delivered ?? deliveredEvent;
    if (delivery) {
      if (nearEdge(delivery.daysAgo, policyConfig.refundWindowDays.value)) {
        issue(`${o.key}: delivered within one day of the ${policyConfig.refundWindowDays.value}-day refund window's edge`);
      }
      continue;
    }
    const lastUpdate = latest(timed) ?? f.created;
    if (nearEdge(lastUpdate.daysAgo, agentConfig.staleTrackingDays)) {
      issue(`${o.key}: tracking last updated within one day of the ${agentConfig.staleTrackingDays}-day stale tracking edge`);
    }
  }
}

function checkLines(o: DemoOrder, catalogue: Map<string, string>, issue: Issue): void {
  for (const l of o.lineItems) {
    if (catalogue.get(l.title) === undefined || catalogue.get(l.title) !== l.unitPrice) {
      issue(`${o.key}: line ${l.id} is not a catalogue item at its catalogue price`);
    }
    if (l.requiresShipping !== true) issue(`${o.key}: line ${l.id} must require shipping`);
  }
}

function checkAddress(o: DemoOrder, issue: Issue): void {
  const a = o.shippingAddress;
  if (!a || a.countryCode !== "US") return;
  const name = a.provinceCode === null ? undefined : US_STATES[a.provinceCode];
  if (name === undefined || a.province !== name || a.country !== "United States") {
    issue(`${o.key}: a US address needs a state code, its state's name and the country "United States"`);
  }
}

function checkCarrier(o: DemoOrder, issue: Issue): void {
  const prefix = `PW${o.name.replace(/^#/, "")}`;
  for (const f of o.fulfillments ?? []) {
    if (f.carrier !== CARRIER) issue(`${o.key}: fulfillment ${f.id} carrier must be ${CARRIER}`);
    if (!f.trackingNumber?.startsWith(prefix) || !/^PW\d+$/.test(f.trackingNumber)) {
      issue(`${o.key}: fulfillment ${f.id} tracking number must be digits after ${prefix}`);
    }
    if (URL.parse(f.trackingUrl ?? "")?.hostname !== "example.com") issue(`${o.key}: fulfillment ${f.id} tracking URL must be on example.com`);
  }
}

/** Two orders of one customer at least 24 hours apart, so "newest order" is never ambiguous. */
function checkOrderGaps(orders: DemoOrder[], issue: Issue): void {
  const at = (o: DemoOrder) => wallMinutes({ daysAgo: o.processedDaysAgo, time: o.processedTime ?? "00:00" });
  for (const [i, a] of orders.entries()) {
    for (const b of orders.slice(i + 1)) {
      if (a.emailTag === b.emailTag && Math.abs(at(a) - at(b)) < MIN_ORDER_GAP_MINUTES) {
        issue(`${a.key} and ${b.key}: one customer's orders less than 24 hours apart by processedAt`);
      }
    }
  }
}

function checkUnique(orders: DemoOrder[], issue: Issue): void {
  for (const field of ["key", "name", "id"] as const) {
    const seen = new Set<string>();
    for (const o of orders) {
      if (seen.has(o[field])) issue(`${o[field]}: order ${field} used more than once`);
      seen.add(o[field]);
    }
  }
}

/**
 * The demo store: the customers, catalogue and orders that eval fixtures read through the fake store
 * and the seed writes to the dev store. Every order can be seeded; orders that test an edge are added
 * per eval case instead.
 */
export const demoStoreSchema = z
  .strictObject({
    customers: z.array(demoCustomer),
    catalogue: z.array(catalogueItem),
    orders: z.array(demoOrder),
  })
  .superRefine((store, ctx) => {
    const issue: Issue = (message) => ctx.addIssue({ code: "custom", message });
    const customers = new Map(store.customers.map((c) => [c.emailTag, c]));
    const catalogue = new Map(store.catalogue.map((c) => [c.title, c.unitPrice]));
    checkUnique(store.orders, issue);
    checkOrderGaps(store.orders, issue);
    for (const o of store.orders) {
      const customer = customers.get(o.emailTag);
      if (!customer) issue(`${o.key}: no demo customer has the tag ${o.emailTag}`);
      else if (customer.firstName !== o.customerFirstName) issue(`${o.key}: first name is not ${customer.firstName}'s`);
      checkDates(o, issue);
      checkWindowEdges(o, issue);
      checkLines(o, catalogue, issue);
      checkAddress(o, issue);
      checkCarrier(o, issue);
    }
  });

export type DemoStore = z.infer<typeof demoStoreSchema>;
export type DemoCustomer = z.infer<typeof demoCustomer>;

export const demoStore: DemoStore = demoStoreSchema.parse(demoStoreDefinition);

export const sharedOrders: SharedOrder[] = demoStore.orders;
