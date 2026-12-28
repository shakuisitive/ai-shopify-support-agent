import { eq } from "drizzle-orm";
import type { Db } from "../db/db";
import type { Env } from "../config/env";
import { tickets } from "../db/schema";
import { looksLikeEmail } from "../operators/operators";
import { normaliseAddress } from "./adapter";
import { connectLocalInbox, localInboxAdapter, queueLocalInboundEmail } from "./local-adapter";
import { latestThreadingHeaders } from "./queries";
import type { OnActivity } from "./ingest";
import { syncInbox } from "./sync";

export type DevToolsSettings = Pick<Env, "DEV_TOOLS" | "NODE_ENV" | "INBOX_ADAPTER" | "LOCAL_INBOX_ADDRESS" | "INBOX_BODY_MAX_CHARS">;

export type DevToolsRefusal = "dev_tools_off" | "production" | "not_local_adapter";

/**
 * Why a dev tool must refuse, or null when it may run. The env loader already refuses
 * `DEV_TOOLS` in production; this checks again, since dev tools fake and wipe Ticket data.
 * Tools that fake mail also need the local adapter, so fake mail never mixes with real Gmail.
 */
export function devToolsRefusal(
  settings: DevToolsSettings,
  options: { needsLocalAdapter: boolean },
): DevToolsRefusal | null {
  if (!settings.DEV_TOOLS) return "dev_tools_off";
  if (settings.NODE_ENV === "production") return "production";
  if (options.needsLocalAdapter && settings.INBOX_ADAPTER !== "local") return "not_local_adapter";
  return null;
}

export interface SimulatedEmail {
  fromAddress: string;
  fromName: string;
  subject: string;
  body: string;
  /** Null starts a new thread. */
  replyToTicketId: string | null;
}

export type SimulateEmailError =
  | DevToolsRefusal
  | "invalid_from"
  | "empty_subject"
  | "empty_body"
  | "unknown_ticket"
  /** A Gmail Inbox is already recorded, so fake mail would mix with it. */
  | "inbox_not_local";

export type SimulateEmailResult = { ok: true; ticketId: string } | { ok: false; error: SimulateEmailError };

/**
 * Queues a fake customer email in the local mailbox and runs one sync, so it takes exactly the
 * path Gmail mail takes. Returns the Ticket it landed on.
 */
export async function simulateEmail(input: {
  db: Db;
  settings: DevToolsSettings;
  now: Date;
  email: SimulatedEmail;
  /** Receives the sync's counts-only log line. */
  log: (line: string) => void;
  /** Runs when the email lands on a Ticket, as it does for Gmail mail. */
  onActivity: OnActivity;
}): Promise<SimulateEmailResult> {
  const { db, settings, now, email } = input;
  const refusal = devToolsRefusal(settings, { needsLocalAdapter: true });
  if (refusal) return { ok: false, error: refusal };

  const fromAddress = normaliseAddress(email.fromAddress);
  if (!looksLikeEmail(fromAddress)) return { ok: false, error: "invalid_from" };
  const subject = email.subject.trim();
  if (subject === "") return { ok: false, error: "empty_subject" };
  if (email.body.trim() === "") return { ok: false, error: "empty_body" };

  let thread = null;
  if (email.replyToTicketId !== null) {
    const latest = await latestThreadingHeaders({ db, ticketId: email.replyToTicketId });
    if (!latest) return { ok: false, error: "unknown_ticket" };
    thread = { threadId: latest.gmailThreadId, inReplyTo: latest.rfcMessageId, references: latest.references };
  }

  const adapter = localInboxAdapter({ db, address: settings.LOCAL_INBOX_ADDRESS });
  if ((await connectLocalInbox({ db, adapter, now })) !== "local") return { ok: false, error: "inbox_not_local" };

  const fromName = email.fromName.trim();
  const { threadId } = await queueLocalInboundEmail({
    db,
    inboxAddress: settings.LOCAL_INBOX_ADDRESS,
    now,
    email: { fromAddress, fromName: fromName === "" ? null : fromName, subject, body: email.body, thread },
  });
  await syncInbox({ db, adapter, now, bodyMaxChars: settings.INBOX_BODY_MAX_CHARS, log: input.log, onActivity: input.onActivity });

  const [ticket] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.gmailThreadId, threadId));
  // The sync just ingested this thread's message, so its Ticket exists.
  if (!ticket) throw new Error("the simulated email did not reach a Ticket");
  return { ok: true, ticketId: ticket.id };
}
