/**
 * The `fixtures:record` operation: reads the seeded orders behind the fulfillment fixtures from the
 * allowed dev store and returns each as a recorded response, ready to commit. Read-only.
 */
import type { SeedClient } from "../store/shopify/seed";
import { evalEmailOf, type DemoStore } from "./orders";
import { seedTag } from "./seed";

/** Each fulfillment fixture and the seeded order it is recorded from. */
export const FULFILLMENT_RECORDINGS = [
  { file: "order-fulfilled.json", key: "out-for-delivery" },
  { file: "order-partly-fulfilled.json", key: "frank-partly-fulfilled" },
  { file: "order-partly-refunded.json", key: "partly-refunded" },
] as const;

/** A response as the fixtures hold it: the HTTP status and the parsed GraphQL body. */
export interface Recording {
  status: number;
  body: { data?: { order?: Record<string, unknown> | null } | null } & Record<string, unknown>;
}

export interface RecordDeps {
  client: Pick<SeedClient, "findBySeedTag">;
  /** Sends the store's own snapshot query for the order and returns Shopify's response as received. */
  readSnapshot: (orderId: string) => Promise<Recording>;
  definition: DemoStore;
  /** Values no recording may hold, such as the shop domain, the app credentials and the email base. Matched in any case. */
  secrets: string[];
}

export interface RecordedFile {
  file: string;
  text: string;
}

// Fixtures hold only the stand-in addresses evals use and the placeholder addresses of the older fixtures.
const EMAIL = /[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const ALLOWED_EMAIL_HOSTS = new Set(["example.test", "example.com"]);

/** Why the text may not be committed, never quoting the value it found, or null when it may. */
export function findLeak(text: string, secrets: string[] = []): string | null {
  const lower = text.toLowerCase();
  const secret = secrets.findIndex((s) => s.length > 0 && lower.includes(s.toLowerCase()));
  if (secret >= 0) return `it holds secret number ${secret + 1}`;
  for (const [, host] of text.matchAll(EMAIL)) {
    if (!ALLOWED_EMAIL_HOSTS.has(host!.toLowerCase())) return "it holds an email address outside the example domains";
  }
  return null;
}

/**
 * Records every fulfillment fixture, the customer's real address replaced by the eval stand-in.
 * Throws, naming the fixture, if any recording would still hold a secret or a real address, so
 * either all fixtures are returned or none.
 */
export async function recordFixtures(deps: RecordDeps): Promise<RecordedFile[]> {
  const files: RecordedFile[] = [];
  for (const { file, key } of FULFILLMENT_RECORDINGS) {
    const order = deps.definition.orders.find((o) => o.key === key)!;
    const tag = seedTag(key);
    const refs = await deps.client.findBySeedTag(tag);
    if (refs.length !== 1) {
      throw new Error(`${key}: ${refs.length === 0 ? "no order carries" : `${refs.length} orders carry`} ${tag}; run npm run seed first`);
    }
    const id = refs[0]!.id;
    const recording = await deps.readSnapshot(id);
    const read = recording.body.data?.order;
    if (!read) throw new Error(`${key}: ${id} read back as no order`);
    const body = { ...recording.body, data: { ...recording.body.data, order: { ...read, email: evalEmailOf(order) } } };
    const text = `${JSON.stringify({ status: recording.status, body }, null, 2)}\n`;
    const why = findLeak(text, deps.secrets);
    if (why) throw new Error(`refusing to record ${file} from ${key}: ${why}`);
    files.push({ file, text });
  }
  return files;
}
