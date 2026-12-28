import { randomUUIDv7 } from "node:crypto";
import { inArray } from "drizzle-orm";
import { DEFAULT_STORE_TIMEZONE } from "../config/env";
import { GMAIL_LOCAL_PART } from "../config/seed-env";
import type { Db } from "../db/db";
import { tickets } from "../db/schema";
import { normaliseAddress } from "./adapter";
import { formatAddressHeader } from "./address-header";
import { devToolsRefusal, type DevToolsRefusal, type DevToolsSettings } from "./dev-tools";
import { FIXTURE_THREADS, STORE_SENDER_NAME, type FixtureThread } from "./fixtures";
import type { OnActivity } from "./ingest";
import { connectLocalInbox, localInboxAdapter, queueLocalMessage, type LocalMailboxMessage } from "./local-adapter";
import { syncInbox } from "./sync";

export type FixturesSettings = DevToolsSettings & { SEED_CUSTOMER_EMAIL_BASE?: string | undefined };

/**
 * `demo`: `<key>@demo-store.test`, safe for anything public. `seeded-orders`: the seeded store's
 * `<base>+<key>@gmail.com`, so a local agent run finds the customers' orders. Never for screenshots.
 */
export type FixtureAddresses = "demo" | "seeded-orders";

export type LoadFixturesError =
  | DevToolsRefusal
  /** `seeded-orders` without a usable `SEED_CUSTOMER_EMAIL_BASE`. */
  | "seed_base_invalid"
  /** A Gmail Inbox is already recorded, so fake mail would mix with it. */
  | "inbox_not_local";

export type LoadFixturesResult =
  | { ok: true; threads: number; messages: number; ticketIds: string[] }
  | { ok: false; error: LoadFixturesError };

const DEMO_DOMAIN = "demo-store.test";

/**
 * Queues the committed fixture threads in the local mailbox and runs one sync, so they take exactly
 * the path Gmail mail takes. Times are offsets from `now`. Logs only counts: the addresses it
 * builds are never written to `log`.
 */
export async function loadFixtures(input: {
  db: Db;
  settings: FixturesSettings;
  now: Date;
  addresses?: FixtureAddresses;
  /** Receives counts-only lines. */
  log: (line: string) => void;
  /** Runs for each fixture Message that is new activity on a Ticket, as it does for Gmail mail. */
  onActivity: OnActivity;
  threads?: readonly FixtureThread[];
}): Promise<LoadFixturesResult> {
  const { db, settings, now } = input;
  const threads = input.threads ?? FIXTURE_THREADS;
  const refusal = devToolsRefusal(settings, { needsLocalAdapter: true });
  if (refusal) return { ok: false, error: refusal };

  let customerAddress: (key: string) => string;
  if ((input.addresses ?? "demo") === "demo") {
    customerAddress = (key) => `${key}@${DEMO_DOMAIN}`;
  } else {
    const base = settings.SEED_CUSTOMER_EMAIL_BASE;
    if (base === undefined || !GMAIL_LOCAL_PART.test(base)) return { ok: false, error: "seed_base_invalid" };
    customerAddress = (key) => normaliseAddress(`${base}+${key}@gmail.com`);
  }

  const inboxAddress = normaliseAddress(settings.LOCAL_INBOX_ADDRESS);
  const adapter = localInboxAdapter({ db, address: inboxAddress });
  if ((await connectLocalInbox({ db, adapter, now })) !== "local") return { ok: false, error: "inbox_not_local" };

  const mailbox = threads.flatMap((thread) => threadMessages(thread, { now, inboxAddress, customerAddress }));
  // Oldest first, as the mail arrived, so each thread's first Message opens its Ticket.
  mailbox.sort((a, b) => a.internalDate.getTime() - b.internalDate.getTime());
  for (const message of mailbox) await queueLocalMessage({ db, message });
  await syncInbox({ db, adapter, now, bodyMaxChars: settings.INBOX_BODY_MAX_CHARS, log: input.log, onActivity: input.onActivity });

  const threadIds = [...new Set(mailbox.map((m) => m.threadId))];
  const loaded = await db.select({ id: tickets.id }).from(tickets).where(inArray(tickets.gmailThreadId, threadIds));
  input.log(`fixtures: threads=${threads.length} messages=${mailbox.length} tickets=${loaded.length}`);
  return { ok: true, threads: threads.length, messages: mailbox.length, ticketIds: loaded.map((t) => t.id) };
}

/** One thread's Messages as the local mailbox holds them, each reply quoting the thread so far. */
function threadMessages(
  thread: FixtureThread,
  context: { now: Date; inboxAddress: string; customerAddress: (key: string) => string },
): LocalMailboxMessage[] {
  const threadId = `local-thread-${randomUUIDv7()}`;
  const customer = thread.messages.find((m) => m.from !== "store")?.from;
  if (customer === undefined || customer === "store") throw new Error(`fixture thread "${thread.key}" has no customer`);
  const customerAddress = context.customerAddress(customer.key);
  const domain = context.inboxAddress.split("@")[1];

  const queued: LocalMailboxMessage[] = [];
  let previous: QuotedMessage | null = null;
  let references: string[] = [];
  for (const message of thread.messages) {
    const fromStore = message.from === "store";
    const sender = message.from === "store" ? null : message.from;
    const name = sender ? sender.name : STORE_SENDER_NAME;
    const address = sender ? context.customerAddress(sender.key) : context.inboxAddress;
    const at = new Date(context.now.getTime() - message.minutesAgo * 60_000);
    const body: string = message.quotesHistory && previous ? `${message.body}\n\n${quote(previous)}` : message.body;
    const rfcMessageId = `<${randomUUIDv7()}@${domain}>`;
    const inReplyTo = references.at(-1) ?? null;
    queued.push({
      threadId,
      labels: fromStore ? ["SENT"] : ["INBOX"],
      fromHeader: formatAddressHeader(address, name),
      toAddress: fromStore ? customerAddress : context.inboxAddress,
      subject: message.subject,
      textBody: body,
      htmlBody: null,
      internalDate: at,
      rfcMessageId,
      inReplyTo,
      references: references.length > 0 ? references.join(" ") : null,
      attachmentCount: message.attachmentCount ?? 0,
    });
    references = [...references, rfcMessageId];
    previous = { body, name, address, at };
  }
  return queued;
}

const attributionTime = new Intl.DateTimeFormat("en-US", {
  timeZone: DEFAULT_STORE_TIMEZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** What a reply needs of the Message before it to quote it. */
interface QuotedMessage {
  body: string;
  name: string;
  address: string;
  at: Date;
}

/** The earlier Message as a mail client quotes it under a reply. */
function quote(previous: QuotedMessage): string {
  const parts = Object.fromEntries(attributionTime.formatToParts(previous.at).map((p) => [p.type, p.value]));
  const when = `${parts.weekday}, ${parts.month} ${parts.day}, ${parts.year} at ${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
  const quoted = previous.body
    .split("\n")
    .map((line) => (line === "" || line.startsWith(">") ? `>${line}` : `> ${line}`))
    .join("\n");
  return `On ${when} ${previous.name} <${previous.address}> wrote:\n${quoted}`;
}
