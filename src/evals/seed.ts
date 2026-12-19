/**
 * The `seed` operation: pushes the demo store definition into the allowed dev store through the
 * guarded seed client. Dependencies are injected so tests run it against an in-memory store.
 */
import { StoreError } from "../store/errors";
import type { Store } from "../store/snapshot";
import { SEED_TAG_PREFIX, type SeedClient, type SeedOrderRef } from "../store/shopify/seed";
import { instantDaysAgo } from "../store/fake-dates";
import type { DemoCustomer, DemoStore } from "./orders";

type DemoOrder = DemoStore["orders"][number];

export interface SeedDeps {
  client: SeedClient;
  /** The normal store reader, for the order-name lookup the agent itself uses. */
  store: Pick<Store, "findOrdersByNumber">;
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
  const result: SeedResult = { created: [], names: {}, customNames: true };
  for (const [i, order] of deps.definition.orders.entries()) {
    const input = () => createInput(deps, order, seedTime, result.customNames);
    const { ref, created } = await ensureOrder(deps, order, input, beforeCreate);
    deps.log(`${created ? "created" : "found"} ${order.key} ${ref.name}`);
    if (created) result.created.push(order.key);
    result.names[order.key] = ref.name;
    if (i === 0) {
      // The agent finds orders by name, so a custom name is only worth giving if that lookup finds it.
      const refs = await deps.store.findOrdersByNumber(order.name);
      result.customNames = refs.some((r) => r.id === ref.id);
      if (!result.customNames) deps.log(`a lookup of ${order.name} did not find ${order.key}; Shopify names the rest`);
    }
  }
  return result;
}

const CREATE_ATTEMPTS = 3;
/** How long to wait after a throttled create when Shopify gives no Retry-After. */
const THROTTLE_WAIT_MS = CREATE_WINDOW_MS;

/**
 * Finds the order by its seed tag, creating it if missing. A create that is throttled or whose
 * outcome is unclear is never repeated blind: the next attempt starts by looking the tag up again.
 */
async function ensureOrder(
  deps: SeedDeps,
  order: DemoOrder,
  input: () => Record<string, unknown>,
  beforeCreate: () => Promise<void>,
): Promise<{ ref: Pick<SeedOrderRef, "id" | "name">; created: boolean }> {
  let tried = false;
  for (let attempt = 1; ; attempt++) {
    const found = await findOne(deps, order);
    if (found) return { ref: found, created: tried };
    if (attempt > CREATE_ATTEMPTS) throw new Error(`${order.key}: not created after ${CREATE_ATTEMPTS} attempts`);
    await beforeCreate();
    tried = true;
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
      } else {
        throw new Error(`${order.key}: create failed (${detail.kind})`, { cause: e });
      }
    }
  }
}

/** The orderCreate input for a definition order: a test order paid by a manual sale, dated from the seed time. */
function createInput(deps: SeedDeps, order: DemoOrder, seedTime: Date, customName: boolean): Record<string, unknown> {
  const customer = deps.definition.customers.find((c) => c.emailTag === order.emailTag);
  const email = deps.emails[order.emailTag];
  if (!customer || !email) throw new Error(`${order.key}: no address for its customer`);
  const processedAt = instantDaysAgo(seedTime, deps.timeZone, { daysAgo: order.processedDaysAgo, time: order.processedTime });
  const money = (amount: string) => ({ shopMoney: { amount, currencyCode: order.currency } });
  const a = order.shippingAddress;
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
    ...(a && {
      shippingAddress: {
        firstName: a.firstName,
        lastName: a.lastName,
        address1: a.address1,
        address2: a.address2,
        city: a.city,
        provinceCode: a.provinceCode,
        zip: a.zip,
        countryCode: a.countryCode,
      },
    }),
  };
}

async function findOne(deps: SeedDeps, order: DemoOrder): Promise<SeedOrderRef | undefined> {
  const refs = await deps.client.findBySeedTag(seedTag(order.key));
  if (refs.length > 1) throw new Error(`${order.key}: ${refs.length} orders carry its seed tag`);
  return refs[0];
}

