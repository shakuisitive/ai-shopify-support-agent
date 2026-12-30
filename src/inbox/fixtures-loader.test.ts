import { describe, expect, it } from "vitest";
import { useTestDb } from "../db/testing/test-db";
import { inbox, messages, tickets } from "../db/schema";
import type { DevToolsSettings } from "./dev-tools";
import { loadFixtures, type FixturesSettings } from "./fixtures-loader";
import { connectLocalInbox, localInboxAdapter } from "./local-adapter";
import { getTicketThread, listTickets } from "./queries";
import { ignoreActivity } from "./testing/activity";

const db = useTestDb();
const now = new Date("2026-12-25T15:00:00Z");
const minutesAgo = (n: number) => new Date(now.getTime() - n * 60_000);
const hoursAgo = (n: number) => minutesAgo(n * 60);

const devTools: DevToolsSettings = {
  DEV_TOOLS: true,
  NODE_ENV: "development",
  INBOX_ADAPTER: "local",
  LOCAL_INBOX_ADDRESS: "support@demo-store.test",
  INBOX_BODY_MAX_CHARS: 8000,
};
/** A made-up base, standing in for the real one in `.env`. */
const FAKE_BASE = "demo.base";
const settings: FixturesSettings = { ...devTools, SEED_CUSTOMER_EMAIL_BASE: FAKE_BASE };

function load(overrides: Partial<Parameters<typeof loadFixtures>[0]> = {}) {
  const lines: string[] = [];
  const result = loadFixtures({ db: db(), settings, now, log: (line) => lines.push(line), onActivity: ignoreActivity, ...overrides });
  return { result, lines };
}

async function loaded(overrides: Partial<Parameters<typeof loadFixtures>[0]> = {}) {
  const { result, lines } = load(overrides);
  const value = await result;
  if (!value.ok) throw new Error(value.error);
  return { ...value, lines };
}

const ADDRESS = /[^\s<>"()]+@[^\s<>"()]+/g;

describe("loadFixtures", () => {
  it("fills the Inbox with the expected Tickets, statuses and order", async () => {
    const { ticketIds } = await loaded();

    const list = await listTickets({ db: db() });
    expect(list.map((t) => [t.customerEmail, t.subject, t.status])).toEqual([
      ["alice@demo-store.test", "Where is my Canvas Tote? Order #5001", "processing"],
      ["erin@demo-store.test", "Order #5011 hasn't moved", "processing"],
      ["henry@demo-store.test", "Mugs for our café", "processing"],
      ["bob@demo-store.test", "Chipped mug in order #5002", "processing"],
      ["carol@demo-store.test", "New shipping address for order #5005", "processing"],
      ["carol@demo-store.test", "Please cancel order #5004", "processing"],
      ["dan@demo-store.test", "Refund for order #5007", "processing"],
      ["frank@demo-store.test", "Enamel Pin Set missing from order #5013", "processing"],
      ["grace@demo-store.test", "Returns on a gift?", "answered"],
    ]);
    expect(new Set(ticketIds)).toEqual(new Set(list.map((t) => t.id)));
    expect(list.find((t) => t.customerEmail === "alice@demo-store.test")).toMatchObject({
      customerName: "Alice Morgan",
      lastMessageAt: minutesAgo(50),
      waitingSince: hoursAgo(26),
    });
    expect(list.find((t) => t.customerEmail === "grace@demo-store.test")).toMatchObject({
      lastMessageAt: hoursAgo(19),
      waitingSince: null,
    });
  });

  it("covers follow-ups, an Operator reply from Gmail, attachments, the body cap and a long thread", async () => {
    await loaded();
    const threads = await Promise.all(
      (await listTickets({ db: db() })).map(async (t) => (await getTicketThread({ db: db(), ticketId: t.id }))!),
    );
    const bySubject = (subject: string) => threads.find((t) => t.ticket.subject === subject)!;

    const followUps = threads.filter((t) => t.messages.filter((m) => m.direction === "inbound").length > 1);
    expect(followUps.length).toBeGreaterThanOrEqual(3);

    const alice = bySubject("Where is my Canvas Tote? Order #5001").messages;
    expect(alice[1]!.newContent).toMatch(/^Sorry, one more thing/);
    expect(alice[1]!.newContent).not.toContain("I ordered a Canvas Tote");
    expect(alice[1]!.fullText).toMatch(/^On .* Alice Morgan <alice@demo-store\.test> wrote:$/m);
    expect(alice[1]!.fullText).toContain("> I ordered a Canvas Tote four days ago");

    const grace = bySubject("Returns on a gift?").messages;
    expect(grace.map((m) => [m.direction, m.fromAddress])).toEqual([
      ["inbound", "grace@demo-store.test"],
      ["outbound", "support@demo-store.test"],
    ]);

    const bob = bySubject("Chipped mug in order #5002").messages;
    expect(bob.map((m) => m.attachmentCount)).toEqual([0, 2]);

    const frank = bySubject("Enamel Pin Set missing from order #5013").messages;
    expect(frank).toHaveLength(1);
    expect(frank[0]!.bodyTruncated).toBe(true);
    expect(frank[0]!.newContent).toHaveLength(8000);

    const erin = bySubject("Order #5011 hasn't moved").messages;
    expect(erin.length).toBeGreaterThan(8);
    expect(erin.filter((m) => m.direction === "outbound")).toHaveLength(4);
    expect(erin.map((m) => m.internalDate)).toEqual(
      [...erin.map((m) => m.internalDate)].sort((a, b) => a.getTime() - b.getTime()),
    );

    const truncated = threads.flatMap((t) => t.messages).filter((m) => m.bodyTruncated);
    expect(truncated).toHaveLength(1);
  });

  it("uses only @demo-store.test addresses on every Ticket and Message, even with SEED_CUSTOMER_EMAIL_BASE set", async () => {
    await loaded();

    const ticketRows = await db().select().from(tickets);
    const messageRows = await db().select().from(messages);
    expect(ticketRows.length).toBeGreaterThan(0);
    const addresses = [
      ...ticketRows.map((t) => t.customerEmail),
      ...messageRows.map((m) => m.fromAddress),
      ...messageRows.flatMap((m) => [...m.fullText.matchAll(ADDRESS)].map((x) => x[0])),
    ];
    expect(addresses.length).toBeGreaterThan(ticketRows.length + messageRows.length);
    for (const address of addresses) expect(address).toMatch(/@demo-store\.test$/);
    expect(JSON.stringify({ ticketRows, messageRows })).not.toContain(FAKE_BASE);
  });

  it("builds the seeded orders' +alias addresses from the base only when asked", async () => {
    await loaded({ addresses: "seeded-orders" });

    const emails = (await listTickets({ db: db() })).map((t) => t.customerEmail);
    expect(emails).toContain(`${FAKE_BASE}+alice@gmail.com`);
    expect(emails).toContain(`${FAKE_BASE}+erin@gmail.com`);
    expect(emails.every((e) => e.startsWith(`${FAKE_BASE}+`) && e.endsWith("@gmail.com"))).toBe(true);
  });

  it.each([
    ["missing", undefined],
    ["not a Gmail local part", "has+tag"],
  ])("refuses the seeded-orders addresses when the base is %s, and stores nothing", async (_case, base) => {
    const { result, lines } = load({ addresses: "seeded-orders", settings: { ...settings, SEED_CUSTOMER_EMAIL_BASE: base } });

    expect(await result).toEqual({ ok: false, error: "seed_base_invalid" });
    expect(await listTickets({ db: db() })).toEqual([]);
    expect(lines.join("\n")).not.toContain("has+tag");
  });

  it("logs only counts, never an address it built", async () => {
    const demo = await loaded();
    const seeded = await loaded({ addresses: "seeded-orders" });

    const output = [...demo.lines, ...seeded.lines].join("\n");
    expect(demo.lines.length).toBeGreaterThan(0);
    expect(output).not.toContain("@");
    expect(output).not.toContain(FAKE_BASE);
  });

  it.each([
    ["without DEV_TOOLS", { DEV_TOOLS: false }, "dev_tools_off"],
    ["in production", { NODE_ENV: "production" }, "production"],
    ["without the local adapter", { INBOX_ADAPTER: "gmail" as const }, "not_local_adapter"],
  ])("refuses %s and stores nothing", async (_case, override, error) => {
    const { result } = load({ settings: { ...settings, ...override } });

    expect(await result).toEqual({ ok: false, error });
    expect(await listTickets({ db: db() })).toEqual([]);
    expect(await db().select().from(inbox)).toEqual([]);
  });

  it("refuses when a Gmail Inbox is recorded, so fake mail never mixes with it", async () => {
    await connectLocalInbox({ db: db(), adapter: localInboxAdapter({ db: db(), address: "support@demo-store.test" }), now });
    await db().update(inbox).set({ adapter: "gmail" });

    const { result } = load();

    expect(await result).toEqual({ ok: false, error: "inbox_not_local" });
    expect(await listTickets({ db: db() })).toEqual([]);
  });
});
