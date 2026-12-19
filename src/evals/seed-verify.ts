/**
 * The `seed:verify` operation: reads every seeded order from the allowed dev store and lists where it
 * differs from the demo store definition. Read-only. Shopify-assigned ids are never compared.
 */
import type { Money, Snapshot } from "../store/snapshot";
import { instantDaysAgo } from "../store/fake-dates";
import type { DayOffset, DemoStore } from "./orders";
import { searchPatiently, seedTag, type SeedDeps } from "./seed";

type DemoOrder = DemoStore["orders"][number];

export type VerifyDeps = Pick<SeedDeps, "sleep" | "definition" | "emails" | "timeZone"> & {
  client: Pick<SeedDeps["client"], "findBySeedTag">;
  store: Pick<SeedDeps["store"], "buildSnapshot">;
  /**
   * Keep searching a while before taking an order as missing, as right after a seed, when search has
   * not yet caught up with the orders just created. Off, a missing order is reported at once.
   */
  patient?: boolean;
};

export interface VerifyResult {
  /** The store-timezone day the orders were seeded on, `YYYY-MM-DD`, or null when no seeded order was found. */
  seedDay: string | null;
  /** Every difference from the definition, one line each, naming the order key. Never holds an email. */
  mismatches: string[];
}

type Read = { order: DemoOrder; snap: Snapshot } | { order: DemoOrder; missing: string };

/**
 * Finds each definition order by its seed tag, reads it through the normal store reader and compares
 * it with the definition. Day offsets are resolved against the seed day, worked out from the orders'
 * own `processedAt` and offsets. When the orders disagree, that is a mismatch of its own, the day most
 * orders give wins, and each order off it shows as a `processedAt` mismatch. Only backdated dates are
 * compared: `processedAt` and tracking event times. Fulfillment, refund and cancel times hold the
 * moment the seed ran, so only their presence counts.
 */
export async function verifySeed(deps: VerifyDeps): Promise<VerifyResult> {
  const reads: Read[] = [];
  for (const order of deps.definition.orders) {
    const tag = seedTag(order.key);
    const search = () => deps.client.findBySeedTag(tag);
    const refs = deps.patient ? await searchPatiently(deps, search) : await search();
    if (refs.length === 1) reads.push({ order, snap: await deps.store.buildSnapshot(refs[0]!.id) });
    else reads.push({ order, missing: `${order.key}: ${refs.length === 0 ? "no order carries" : `${refs.length} orders carry`} ${tag}` });
  }
  const days = countDays(reads.flatMap((r) => ("snap" in r ? [seedDayOf(deps.timeZone, r.order, r.snap)] : [])));
  const seedDay = days[0]?.[0] ?? null;
  const mismatches: string[] = [];
  if (days.length > 1) {
    mismatches.push(`orders disagree on the seed day: ${days.map(([day, n]) => `${n} on ${day}`).join(", ")}`);
  }
  if (seedDay !== null) {
    const anchor = new Date(Temporal.PlainDate.from(seedDay).toZonedDateTime({ timeZone: deps.timeZone }).epochMilliseconds);
    const at = (offset: DayOffset) => instantDaysAgo(anchor, deps.timeZone, offset);
    for (const r of reads) mismatches.push(...("snap" in r ? compare(deps, r.order, r.snap, at) : [r.missing]));
  } else {
    for (const r of reads) if ("missing" in r) mismatches.push(r.missing);
  }
  return { seedDay, mismatches };
}

/** The day an order was seeded on: its `processedAt` day in the store timezone plus its offset. */
function seedDayOf(timeZone: string, order: DemoOrder, snap: Snapshot): string {
  return Temporal.Instant.from(snap.processedAt)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .add({ days: order.processedDaysAgo })
    .toString();
}

/** Each day with how many orders give it, most first, ties broken by the later day. */
function countDays(days: string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const d of days) counts.set(d, (counts.get(d) ?? 0) + 1);
  return [...counts].sort(([a, m], [b, n]) => n - m || Temporal.PlainDate.compare(b, a));
}

const hundredths = (amount: string) => Math.round(Number(amount) * 100);
const show = (value: unknown) => JSON.stringify(value);

/** Every difference between a seeded order and its definition. */
function compare(deps: VerifyDeps, order: DemoOrder, snap: Snapshot, at: (o: DayOffset) => string): string[] {
  const out: string[] = [];
  const differs = (what: string, actual: unknown, expected: unknown) => {
    if (show(actual) !== show(expected)) out.push(`${order.key}: ${what} is ${show(actual)}, expected ${show(expected)}`);
  };

  differs("name", snap.name, order.name);
  // Never shown: an address is not to be logged.
  if (snap.email !== deps.emails[order.emailTag]) out.push(`${order.key}: email is not its customer's address`);
  differs("customer first name", snap.customerFirstName, order.customerFirstName);
  const processedAt = at({ daysAgo: order.processedDaysAgo, time: order.processedTime });
  if (Date.parse(snap.processedAt) !== Date.parse(processedAt)) differs("processedAt", snap.processedAt, processedAt);
  differs("currency", snap.currency, order.currency);
  differs("fulfillment status", snap.fulfillmentStatus, order.fulfillmentStatus ?? "UNFULFILLED");
  differs("financial status", snap.financialStatus, order.financialStatus === undefined ? "PAID" : order.financialStatus);
  differs("return status", snap.returnStatus, order.returnStatus ?? "NO_RETURN");
  differs("cancelled", snap.cancelledAt !== null, !!order.cancelled);
  differs("cancel reason", snap.cancelReason, order.cancelReason ?? null);

  const differsMoney = (what: string, actual: Money, expected: string) => {
    if (hundredths(actual.amount) !== hundredths(expected) || actual.currencyCode !== order.currency) {
      differs(what, `${actual.amount} ${actual.currencyCode}`, `${expected} ${order.currency}`);
    }
  };
  differsMoney("total", snap.totals.orderTotal, order.total);
  differsMoney("total refunded", snap.totals.totalRefunded, order.totalRefunded);

  out.push(...compareLines(order, snap));

  const refunds = (rs: { amount: string; currencyCode: string; note: string | null }[]) =>
    rs.map((r) => `${money(r.amount)} ${r.currencyCode} ${show(r.note)}`).sort();
  differs(
    "refunds",
    refunds(snap.refunds.map((r) => ({ ...r.amount, note: r.note }))),
    refunds((order.refunds ?? []).map((r) => ({ ...r.amount, note: r.note }))),
  );

  out.push(...compareAddress(order, snap));
  out.push(...compareFulfillments(order, snap, at));
  return out;
}

/** Money text in one form, so `18.0` and `18.00` compare equal. */
const money = (amount: string) => (hundredths(amount) / 100).toFixed(2);

function compareLines(order: DemoOrder, snap: Snapshot): string[] {
  const out: string[] = [];
  const titles = new Set([...order.lineItems.map((l) => l.title), ...snap.lineItems.map((l) => l.title)]);
  for (const title of titles) {
    const wanted = order.lineItems.filter((l) => l.title === title);
    const lines = snap.lineItems.filter((l) => l.title === title);
    if (wanted.length !== 1 || lines.length !== 1) {
      out.push(`${order.key}: ${lines.length} lines titled ${title}, expected ${wanted.length}`);
      continue;
    }
    const w = wanted[0]!;
    const l = lines[0]!;
    const fulfilled = w.fulfilledQuantity ?? 0;
    const pairs: [string, number, number][] = [
      ["quantity", l.quantity, w.quantity],
      ["fulfilled quantity", l.fulfilledQuantity, fulfilled],
      ["refunded quantity", l.refundedQuantity, w.refundedQuantity ?? 0],
      ["unfulfilled quantity", l.unfulfilledQuantity, w.unfulfilledQuantity ?? w.quantity - fulfilled],
    ];
    for (const [what, actual, expected] of pairs) {
      if (actual !== expected) out.push(`${order.key}: ${title} ${what} is ${actual}, expected ${expected}`);
    }
  }
  return out;
}

/** Names the address fields that differ, never their values. */
function compareAddress(order: DemoOrder, snap: Snapshot): string[] {
  const wanted = order.shippingAddress ?? null;
  const actual = snap.shippingAddress;
  if (wanted === null || actual === null) {
    return (wanted === null) === (actual === null)
      ? []
      : [`${order.key}: shipping address is ${actual === null ? "missing" : "there"}, expected ${wanted === null ? "none" : "one"}`];
  }
  const fields = (Object.keys(wanted) as (keyof typeof wanted)[]).filter((k) => actual[k] !== wanted[k]);
  return fields.length > 0 ? [`${order.key}: shipping address differs in ${fields.join(", ")}`] : [];
}

/** Seeded orders have at most one fulfillment; the seed refuses to ship more. */
function compareFulfillments(order: DemoOrder, snap: Snapshot, at: (o: DayOffset) => string): string[] {
  const wanted = order.fulfillments ?? [];
  if (snap.fulfillments.length !== wanted.length) {
    return [`${order.key}: ${snap.fulfillments.length} fulfillments, expected ${wanted.length}`];
  }
  const w = wanted[0];
  const f = snap.fulfillments[0];
  if (!w || !f) return [];
  const actual = {
    status: f.status,
    displayStatus: f.displayStatus,
    carrier: f.carrier,
    trackingNumber: f.trackingNumber,
    trackingUrl: f.trackingUrl,
    estimatedDeliveryAt: f.estimatedDeliveryAt,
    delivered: f.deliveredAt !== null,
    events: sortedEvents(f.events),
  };
  const expected = {
    status: w.status,
    displayStatus: w.displayStatus,
    carrier: w.carrier,
    trackingNumber: w.trackingNumber,
    trackingUrl: w.trackingUrl,
    estimatedDeliveryAt: w.estimatedDeliveryAt,
    delivered: !!w.delivered,
    events: sortedEvents(w.events.map((e) => ({ status: e.status, happenedAt: at(e.at), message: e.message }))),
  };
  const out: string[] = [];
  for (const k of Object.keys(expected) as (keyof typeof expected)[]) {
    if (show(actual[k]) !== show(expected[k])) {
      out.push(`${order.key}: fulfillment ${k} is ${show(actual[k])}, expected ${show(expected[k])}`);
    }
  }
  return out;
}

/** Events as `STATUS at instant: message`, oldest first, with times in one form. */
function sortedEvents(events: { status: string; happenedAt: string; message: string | null }[]): string[] {
  return events
    .map((e) => ({ ...e, ms: Date.parse(e.happenedAt) }))
    .sort((a, b) => a.ms - b.ms)
    .map((e) => `${e.status} at ${new Date(e.ms).toISOString()}: ${show(e.message)}`);
}

/** The lines a verify prints: each mismatch, then a closing summary. */
export function verifyReport(result: VerifyResult): string[] {
  const day = result.seedDay === null ? "no seeded order found" : `seeded on ${result.seedDay}`;
  if (result.mismatches.length === 0) return [`the dev store matches the definition (${day})`];
  const n = result.mismatches.length;
  return [...result.mismatches, `${n} mismatch${n === 1 ? "" : "es"} with the definition (${day})`];
}
