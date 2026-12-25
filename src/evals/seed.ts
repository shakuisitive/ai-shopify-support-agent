/**
 * The `seed` operation: pushes the demo store definition into the allowed dev store through the
 * guarded seed client. Dependencies are injected so tests run it against an in-memory store.
 */
import { buildCancelOrder, buildRefundOrder } from "../store/actions";
import { StoreError } from "../store/errors";
import type { Snapshot, Store } from "../store/snapshot";
import type { StoreWrites } from "../store/writes";
import { SEED_TAG_PREFIX, type SeedClient, type SeedOrderInput, type SeedOrderRef } from "../store/shopify/seed";
import { instantDaysAgo } from "../store/fake-dates";
import type { DayOffset, DemoCustomer, DemoStore, SharedFulfillment } from "./orders";
import { uuidV5 } from "./uuid-v5";

type DemoOrder = DemoStore["orders"][number];

export interface SeedDeps {
  client: SeedClient;
  /** The normal store reader: the order-name lookup the agent itself uses, snapshots and refund previews. */
  store: Pick<Store, "findOrdersByNumber" | "buildSnapshot" | "previewRefund">;
  /** The store writes the executor uses, for refunds and cancels. */
  writes: Pick<StoreWrites, "createRefund" | "startCancel" | "pollJob">;
  /** Milliseconds since the epoch. Dates are resolved from one reading taken at the start. */
  clock: () => number;
  sleep: (ms: number) => Promise<void>;
  definition: DemoStore;
  /** Each demo customer's address, by email tag. */
  emails: Record<string, string>;
  /** The store's IANA time zone, in which the definition's offsets are counted. */
  timeZone: string;
  /** One line per event. Never given an email, token or key. */
  log: (line: string) => void;
}

export interface SeedResult {
  /** Keys of the orders this run created, in definition order. */
  created: string[];
  /** Keys of the orders this run shipped, tracked, refunded or cancelled, in definition order. */
  updated: string[];
  /** Each order's Shopify name, by key. */
  names: Record<string, string>;
  /**
   * Whether a lookup by name finds the first order under its custom name. When it doesn't, the
   * orders created after it go without one, and `names` is the only map from key to name.
   */
  customNames: boolean;
}

/** A demo customer's Gmail alias: `<base>+<tag>@gmail.com`. */
export function customerEmails(base: string, customers: Pick<DemoCustomer, "emailTag">[]): Record<string, string> {
  return Object.fromEntries(customers.map((c) => [c.emailTag, `${base}+${c.emailTag}@gmail.com`]));
}

export const seedTag = (key: string) => `${SEED_TAG_PREFIX}${key}`;

/** The namespace of seed refund keys. Fixed: changing it changes every key. */
const REFUND_KEY_NAMESPACE = "6cd360c6-41aa-4d6c-8267-3c68d209e4a3";

/**
 * A refund's idempotency key: UUIDv5 of the seed key and the created order's id. A resend to the same
 * order is the same refund, and the order created again after a reset gets a new key, so Shopify's
 * memory of the old one cannot clash with it.
 */
const refundKey = (key: string, orderId: string) => uuidV5(REFUND_KEY_NAMESPACE, `${key}:${orderId}`);

/** The dev store's order-create limit. */
const CREATES_PER_WINDOW = 5;
const CREATE_WINDOW_MS = 60_000;

/**
 * Holds order creates to the dev store's limit over a sliding window. It reads the clock for
 * spacing only; order dates come from the one reading taken at the start of the seed.
 */
function createLimiter(deps: Pick<SeedDeps, "clock" | "sleep">) {
  const recent: number[] = [];
  return async function beforeCreate(): Promise<void> {
    if (recent.length >= CREATES_PER_WINDOW) {
      const wait = recent[recent.length - CREATES_PER_WINDOW]! + CREATE_WINDOW_MS - deps.clock();
      if (wait > 0) await deps.sleep(wait);
    }
    recent.push(deps.clock());
    if (recent.length > CREATES_PER_WINDOW) recent.shift();
  };
}

export async function seed(deps: SeedDeps): Promise<SeedResult> {
  const seedTime = new Date(deps.clock());
  const beforeCreate = createLimiter(deps);
  const result: SeedResult = { created: [], updated: [], names: {}, customNames: true };
  for (const [i, order] of deps.definition.orders.entries()) {
    const input = () => createInput(deps, order, seedTime, result.customNames);
    const { ref, created } = await ensureOrder(deps, order, input, beforeCreate);
    deps.log(`${created ? "created" : "found"} ${order.key} ${ref.name}`);
    if (created) result.created.push(order.key);
    result.names[order.key] = ref.name;
    if (i === 0) {
      // The agent finds orders by name, so a custom name is only worth giving if that lookup finds it.
      const refs = await searchPatiently(deps, () => deps.store.findOrdersByNumber(order.name));
      result.customNames = refs.some((r) => r.id === ref.id);
      if (!result.customNames) deps.log(`a lookup of ${order.name} did not find ${order.key}; Shopify names the rest`);
    }
    if (await convergeState(deps, order, ref.id)) result.updated.push(order.key);
  }
  return result;
}

/** Shopify adds a new order to search a little after creating it. */
const SEARCH_TRIES = 7;
const SEARCH_WAIT_MS = 5_000;

/** Runs a search until it finds something, waiting between tries, so an order created moments ago is not missed. */
export async function searchPatiently<T>(deps: Pick<SeedDeps, "sleep">, search: () => Promise<T[]>): Promise<T[]> {
  for (let tried = 1; ; tried++) {
    const found = await search();
    if (found.length > 0 || tried >= SEARCH_TRIES) return found;
    await deps.sleep(SEARCH_WAIT_MS);
  }
}

const CREATE_ATTEMPTS = 3;
/** How long to wait after a throttled create when Shopify gives no Retry-After. */
const THROTTLE_WAIT_MS = CREATE_WINDOW_MS;

/**
 * Finds the order by its seed tag, creating it if missing. A create that is throttled or whose
 * outcome is unclear is never repeated blind: the next attempt starts by looking the tag up again,
 * and after an unclear create it keeps looking long enough for search to catch up with the order.
 */
async function ensureOrder(
  deps: SeedDeps,
  order: DemoOrder,
  input: () => SeedOrderInput,
  beforeCreate: () => Promise<void>,
): Promise<{ ref: Pick<SeedOrderRef, "id" | "name">; created: boolean }> {
  let createSent = false;
  let mayHaveRun = false;
  for (let attempt = 1; ; attempt++) {
    const found = await findOne(deps, order, mayHaveRun);
    // Found after a create this run sent: that create went through.
    if (found) return { ref: found, created: createSent };
    if (attempt > CREATE_ATTEMPTS) throw new Error(`${order.key}: not created after ${CREATE_ATTEMPTS} attempts`);
    await beforeCreate();
    createSent = true;
    try {
      return { ref: await deps.client.orderCreate(input(), { inventoryBehaviour: "BYPASS" }), created: true };
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      const { detail } = e;
      if (detail.kind === "throttled") {
        deps.log(`${order.key}: create throttled, waiting before looking it up again`);
        await deps.sleep(detail.retryAfterMs ?? THROTTLE_WAIT_MS);
      } else if (detail.kind === "unclear" || detail.kind === "unreachable") {
        deps.log(`${order.key}: create ${detail.kind}, looking it up again`);
        mayHaveRun = true;
      } else {
        throw new Error(`${order.key}: create failed (${detail.kind})`, { cause: e });
      }
    }
  }
}

/** The orderCreate input for a definition order: a test order paid by a manual sale, dated from the seed time. */
function createInput(deps: SeedDeps, order: DemoOrder, seedTime: Date, customName: boolean): SeedOrderInput {
  const customer = deps.definition.customers.find((c) => c.emailTag === order.emailTag);
  const email = deps.emails[order.emailTag];
  if (!customer || !email) throw new Error(`${order.key}: no address for its customer`);
  const processedAt = instantDaysAgo(seedTime, deps.timeZone, { daysAgo: order.processedDaysAgo, time: order.processedTime });
  const money = (amount: string) => ({ shopMoney: { amount, currencyCode: order.currency } });
  const address = order.shippingAddress;
  return {
    ...(customName && { name: order.name }),
    email,
    test: true,
    currency: order.currency,
    processedAt,
    tags: [seedTag(order.key)],
    customer: { toUpsert: { email, firstName: customer.firstName, lastName: customer.lastName } },
    lineItems: order.lineItems.map((l) => {
      if (l.unitPrice === undefined) throw new Error(`${order.key}: line ${l.id} has no unit price`);
      return { title: l.title, quantity: l.quantity, requiresShipping: true, priceSet: money(l.unitPrice) };
    }),
    transactions: [{ kind: "SALE", status: "SUCCESS", gateway: "manual", processedAt, amountSet: money(order.total) }],
    ...(address && {
      shippingAddress: {
        firstName: address.firstName,
        lastName: address.lastName,
        address1: address.address1,
        address2: address.address2,
        city: address.city,
        provinceCode: address.provinceCode,
        zip: address.zip,
        countryCode: address.countryCode,
      },
    }),
  };
}

/** The order carrying the order's seed tag, if any. `patient` keeps searching a while before taking "none". */
async function findOne(deps: SeedDeps, order: DemoOrder, patient: boolean): Promise<SeedOrderRef | undefined> {
  const search = () => deps.client.findBySeedTag(seedTag(order.key));
  const refs = patient ? await searchPatiently(deps, search) : await search();
  if (refs.length > 1) throw new Error(`${order.key}: ${refs.length} orders carry its seed tag`);
  return refs[0];
}

/** One missing piece of an order's state: what it is, for logs and errors, and the call that does it. */
interface Work {
  what: string;
  run: () => Promise<void>;
}

/** Failed or unclear calls in a row before the seed stops on an order. */
const STATE_ATTEMPTS = 3;
/** How long to wait after an unclear call before reading the order again. */
const UNCLEAR_WAIT_MS = 5_000;

/**
 * Brings a created order to its defined state: fulfillments, then tracking events, then refunds,
 * then a cancel. Each round re-reads the order through the normal snapshot and does only the first
 * piece still missing, so nothing already there is done again. A failed or unclear call is never
 * repeated blind: the next round starts with a re-read. A piece still missing right after its call
 * went through stops the seed rather than being sent twice. Returns whether anything was written.
 */
async function convergeState(deps: SeedDeps, order: DemoOrder, orderId: string): Promise<boolean> {
  if ((order.fulfillments ?? []).length > 1) {
    // The definition says which lines are fulfilled, not which fulfillment carries them.
    throw new Error(`${order.key}: the seed ships one fulfillment per order, not ${order.fulfillments!.length}`);
  }
  let wrote = false;
  let failures = 0;
  let justDone: string | undefined;
  for (;;) {
    const snap = await deps.store.buildSnapshot(orderId);
    const work = nextWork(deps, order, snap, datesFrom(deps, order, snap));
    if (!work) return wrote;
    if (work.what === justDone) throw new Error(`${order.key}: ${work.what} went through, but the order does not show it`);
    try {
      await work.run();
      deps.log(`${order.key}: ${work.what}`);
      wrote = true;
      failures = 0;
      justDone = work.what;
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      const { detail } = e;
      if (detail.kind !== "throttled" && detail.kind !== "unclear" && detail.kind !== "unreachable") {
        throw new Error(`${order.key}: ${work.what} failed (${detail.kind})`, { cause: e });
      }
      failures += 1;
      if (failures >= STATE_ATTEMPTS) {
        throw new Error(`${order.key}: ${work.what} still not done after ${failures} attempts`, { cause: e });
      }
      deps.log(`${order.key}: ${work.what} ${detail.kind}, reading the order again`);
      await deps.sleep(detail.kind === "throttled" ? (detail.retryAfterMs ?? THROTTLE_WAIT_MS) : UNCLEAR_WAIT_MS);
      justDone = undefined;
    }
  }
}

/**
 * Resolves the order's day offsets against the day it was seeded on, worked out from its own
 * `processedAt`, so an order seeded on an earlier day keeps the event times it was given then.
 */
function datesFrom(deps: SeedDeps, order: DemoOrder, snap: Snapshot): (offset: DayOffset) => string {
  const seedDay = Temporal.Instant.from(snap.processedAt)
    .toZonedDateTimeISO(deps.timeZone)
    .add({ days: order.processedDaysAgo });
  const anchor = new Date(seedDay.epochMilliseconds);
  return (offset) => {
    if (offset.time === undefined) throw new Error(`${order.key}: a date without a fixed local time`);
    return instantDaysAgo(anchor, deps.timeZone, offset);
  };
}

/** The first piece of the order's defined state the snapshot does not show yet, if any. */
function nextWork(deps: SeedDeps, order: DemoOrder, snap: Snapshot, at: (o: DayOffset) => string): Work | undefined {
  const fulfillments = order.fulfillments ?? [];
  for (const f of fulfillments) {
    if (!snap.fulfillments.some((s) => s.trackingNumber === f.trackingNumber)) return ship(deps, order, snap, f);
  }
  for (const f of fulfillments) {
    const shipped = snap.fulfillments.find((s) => s.trackingNumber === f.trackingNumber)!;
    const events = f.events
      .map((e) => ({ ...e, happenedAt: at(e.at) }))
      .sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt));
    for (const e of events) {
      const there = shipped.events.some((s) => s.status === e.status && Date.parse(s.happenedAt) === Date.parse(e.happenedAt));
      if (there) continue;
      return {
        what: `${e.status} event at ${e.happenedAt} on ${f.trackingNumber}`,
        run: async () => {
          await deps.client.fulfillmentEventCreate({
            fulfillmentId: shipped.id,
            status: e.status,
            happenedAt: e.happenedAt,
            ...(e.message !== null && { message: e.message }),
          });
        },
      };
    }
  }
  // A cancelled order's refund comes from its cancel.
  if (!order.cancelled) {
    const missing = order.lineItems.flatMap((l) => {
      const line = lineOf(order, snap, l.title);
      const quantity = (l.refundedQuantity ?? 0) - line.refundedQuantity;
      return quantity > 0 ? [{ lineItemId: line.id, quantity }] : [];
    });
    if (missing.length > 0) return refund(deps, order, snap, missing);
  }
  if (order.cancelled && snap.cancelledAt === null) return cancel(deps, order, snap);
  return undefined;
}

/** Looks at a cancel job this many times, a few seconds apart, before taking its outcome as unclear. */
const JOB_LOOKS = 10;
const JOB_WAIT_MS = 2_000;

/**
 * Cancels the order with notifications off, refunding it when the definition has a refund (the
 * cancel's own). The cancel has no idempotency key, so it is only started from a re-read that shows
 * the order not cancelled, and a job that does not finish in time is unclear: the next round re-reads.
 */
function cancel(deps: SeedDeps, order: DemoOrder, snap: Snapshot): Work {
  return {
    what: "cancel",
    run: async () => {
      const payload = buildCancelOrder({
        actionId: seedTag(order.key),
        ticketId: seedTag(order.key),
        orderId: snap.orderId,
        refund: (order.refunds ?? []).length > 0,
      });
      const jobId = await deps.writes.startCancel(payload);
      for (let look = 1; ; look++) {
        if ((await deps.writes.pollJob(jobId)).done) return;
        if (look >= JOB_LOOKS) throw new StoreError({ kind: "unclear", message: "cancel job not done" });
        await deps.sleep(JOB_WAIT_MS);
      }
    },
  };
}

/**
 * Refunds the missing quantities through the refund path the executor uses, with notifications off,
 * the defined note and the order's refund key. A demo order has at most one refund, so one key per
 * order is enough, and a resend after an unclear refund is the same payload under the same key.
 */
function refund(deps: SeedDeps, order: DemoOrder, snap: Snapshot, lines: { lineItemId: string; quantity: number }[]): Work {
  const defined = order.refunds ?? [];
  const wanted = defined[0];
  if (!wanted || defined.length > 1) {
    throw new Error(`${order.key}: refunded lines need exactly one defined refund, not ${defined.length}`);
  }
  return {
    what: `refund ${wanted.amount.amount}`,
    run: async () => {
      const preview = await deps.store.previewRefund(snap.orderId, lines);
      if (preview.amount.amount !== wanted.amount.amount) {
        throw new Error(`${order.key}: Shopify suggests refunding ${preview.amount.amount}, not ${wanted.amount.amount}`);
      }
      const payload = buildRefundOrder({
        actionId: refundKey(order.key, snap.orderId),
        ticketId: seedTag(order.key),
        orderId: snap.orderId,
        preview,
      });
      const { input } = payload.variables;
      await deps.writes.createRefund({
        ...payload,
        variables: { ...payload.variables, input: { ...input, note: wanted.note ?? input.note } },
      });
    },
  };
}

/** The order line with a definition line's title. Titles are unique within a demo order. */
function lineOf(order: DemoOrder, snap: Snapshot, title: string): Snapshot["lineItems"][number] {
  const lines = snap.lineItems.filter((l) => l.title === title);
  if (lines.length !== 1) throw new Error(`${order.key}: ${lines.length} lines titled ${title}`);
  return lines[0]!;
}

/** Ships a definition fulfillment: its lines at their fulfilled quantities, with its tracking. */
function ship(deps: SeedDeps, order: DemoOrder, snap: Snapshot, f: SharedFulfillment): Work {
  return {
    what: `ship ${f.trackingNumber}`,
    run: async () => {
      const fulfillmentOrders = await deps.client.fulfillmentOrders(snap.orderId);
      const byFulfillmentOrder = new Map<string, { id: string; quantity: number }[]>();
      for (const l of order.lineItems) {
        const quantity = l.fulfilledQuantity ?? 0;
        if (quantity === 0) continue;
        const lineItemId = lineOf(order, snap, l.title).id;
        const fo = fulfillmentOrders.find((x) =>
          x.lineItems.some((li) => li.lineItemId === lineItemId && li.remainingQuantity >= quantity),
        );
        if (!fo) throw new Error(`${order.key}: no fulfillment order has ${quantity} of ${l.title} left to ship`);
        const foLine = fo.lineItems.find((li) => li.lineItemId === lineItemId)!;
        byFulfillmentOrder.set(fo.id, [...(byFulfillmentOrder.get(fo.id) ?? []), { id: foLine.id, quantity }]);
      }
      if (byFulfillmentOrder.size === 0) throw new Error(`${order.key}: fulfillment ${f.trackingNumber} ships no line`);
      await deps.client.fulfillmentCreate({
        lineItemsByFulfillmentOrder: [...byFulfillmentOrder].map(([fulfillmentOrderId, fulfillmentOrderLineItems]) => ({
          fulfillmentOrderId,
          fulfillmentOrderLineItems,
        })),
        trackingInfo: { company: f.carrier, number: f.trackingNumber, url: f.trackingUrl },
      });
    },
  };
}
