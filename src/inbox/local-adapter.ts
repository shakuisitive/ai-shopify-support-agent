import { randomUUIDv7 } from "node:crypto";
import { asc, eq, gt, max } from "drizzle-orm";
import type { Db } from "../db/db";
import { inbox, localInboxMessages, type InboxAdapterKind } from "../db/schema";
import { normaliseAddress, type InboxReader } from "./adapter";

/**
 * The dev and test Inbox: a table of fake mail read through the same calls as Gmail, so mail
 * queued here takes exactly the Gmail sync path. The history point is the mailbox's `seq`.
 */
export function localInboxAdapter(input: { db: Db; address: string }): InboxReader {
  const { db } = input;
  const address = normaliseAddress(input.address);

  async function currentHistoryPoint(): Promise<string> {
    const [row] = await db.select({ seq: max(localInboxMessages.seq) }).from(localInboxMessages);
    return String(row?.seq ?? 0);
  }

  return {
    async listChangesSince(historyPoint) {
      const after = Number(historyPoint);
      if (!Number.isSafeInteger(after) || after < 0) return { kind: "history_expired" };
      const rows = await db
        .select({
          seq: localInboxMessages.seq,
          messageId: localInboxMessages.gmailMessageId,
          threadId: localInboxMessages.gmailThreadId,
          labels: localInboxMessages.labels,
        })
        .from(localInboxMessages)
        .where(gt(localInboxMessages.seq, after))
        .orderBy(asc(localInboxMessages.seq));
      return {
        kind: "changes",
        changes: rows.map(({ messageId, threadId, labels }) => ({ messageId, threadId, labels })),
        historyPoint: String(rows.at(-1)?.seq ?? after),
      };
    },

    async getMessage(messageId) {
      const [row] = await db
        .select()
        .from(localInboxMessages)
        .where(eq(localInboxMessages.gmailMessageId, messageId));
      if (!row) return { gone: true };
      return {
        gmailMessageId: row.gmailMessageId,
        gmailThreadId: row.gmailThreadId,
        labels: row.labels,
        from: { address: normaliseAddress(row.fromAddress), name: row.fromName },
        internalDate: row.internalDate,
        rfcMessageId: row.rfcMessageId,
        references: row.references,
        subject: row.subject,
        text: row.textBody ?? "",
        attachmentCount: row.attachmentCount,
      };
    },

    currentHistoryPoint,

    async profileAddress() {
      return address;
    },
  };
}

/**
 * Records the local adapter as the Inbox, starting from the local mailbox's current point, unless
 * an Inbox is already recorded. Returns which adapter the recorded Inbox uses.
 */
export async function connectLocalInbox(input: {
  db: Db;
  adapter: InboxReader;
  now: Date;
}): Promise<InboxAdapterKind> {
  await input.db
    .insert(inbox)
    .values({
      address: await input.adapter.profileAddress(),
      adapter: "local",
      state: "connected",
      historyPoint: await input.adapter.currentHistoryPoint(),
      connectedAt: input.now,
    })
    .onConflictDoNothing();
  const [row] = await input.db.select({ adapter: inbox.adapter }).from(inbox);
  return row!.adapter;
}

export interface LocalInboundEmail {
  fromAddress: string;
  fromName: string | null;
  subject: string;
  body: string;
  /** Null starts a new thread. */
  thread: { threadId: string; inReplyTo: string | null; references: string | null } | null;
}

/** Puts a fake customer email in the local mailbox, labelled INBOX, for the next sync to pick up. Returns its thread id. */
export async function queueLocalInboundEmail(input: {
  db: Db;
  inboxAddress: string;
  now: Date;
  email: LocalInboundEmail;
}): Promise<{ threadId: string }> {
  const { email } = input;
  const id = randomUUIDv7();
  const domain = normaliseAddress(input.inboxAddress).split("@")[1];
  const rfcMessageId = `<${id}@${domain}>`;
  const threadId = email.thread?.threadId ?? `local-thread-${id}`;
  const references = [email.thread?.references, email.thread?.inReplyTo].filter(Boolean).join(" ") || null;
  await input.db.insert(localInboxMessages).values({
    gmailMessageId: `local-message-${id}`,
    gmailThreadId: threadId,
    labels: ["INBOX"],
    fromAddress: email.fromAddress,
    fromName: email.fromName,
    toAddress: normaliseAddress(input.inboxAddress),
    subject: email.subject,
    textBody: email.body,
    internalDate: input.now,
    rfcMessageId,
    inReplyTo: email.thread?.inReplyTo ?? null,
    references,
  });
  return { threadId };
}
