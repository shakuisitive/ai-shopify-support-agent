import { randomUUIDv7 } from "node:crypto";
import { and, arrayContains, asc, eq, gt, max } from "drizzle-orm";
import type { Db } from "../db/db";
import { inbox, localInboxMessages, type InboxAdapterKind } from "../db/schema";
import { normaliseAddress, type InboxAdapter, type InboxReader } from "./adapter";
import { formatAddressHeader, parseAddressHeader, parseAddressList } from "./address-header";
import { isInboxConnected } from "./inbox-connection";
import { refusalBeforeSending } from "./send";

/**
 * The dev and test Inbox: a table of fake mail read through the same calls as Gmail, so mail
 * queued here takes exactly the Gmail sync path. The history point is the mailbox's `seq`.
 * `send` emails no one: it records the reply in the mailbox, labelled `SENT` and dated `now`,
 * so the next sync reads it back the way Gmail's history reports our sends.
 */
export function localInboxAdapter(input: { db: Db; address: string; now?: () => Date }): InboxAdapter {
  const { db } = input;
  const now = input.now ?? (() => new Date());
  const address = normaliseAddress(input.address);

  async function currentHistoryPoint(): Promise<string> {
    const [row] = await db.select({ seq: max(localInboxMessages.seq) }).from(localInboxMessages);
    return String(row?.seq ?? 0);
  }

  return {
    kind: "local",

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

    async listRecentInbox(since) {
      const rows = await db
        .select({
          messageId: localInboxMessages.gmailMessageId,
          threadId: localInboxMessages.gmailThreadId,
          labels: localInboxMessages.labels,
        })
        .from(localInboxMessages)
        .where(and(arrayContains(localInboxMessages.labels, ["INBOX"]), gt(localInboxMessages.internalDate, since)))
        .orderBy(asc(localInboxMessages.seq));
      return { changes: rows, capped: false };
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
        from: parseAddressHeader(row.fromHeader),
        autoSubmitted: row.autoSubmitted,
        precedence: row.precedence,
        listId: row.listId,
        listUnsubscribe: row.listUnsubscribe,
        recipients: parseAddressList([row.toAddress]),
        internalDate: row.internalDate,
        rfcMessageId: row.rfcMessageId,
        references: row.references,
        subject: row.subject,
        text: row.textBody,
        html: row.htmlBody,
        attachmentCount: row.attachmentCount,
        actionId: row.actionId,
      };
    },

    currentHistoryPoint,

    async profileAddress() {
      return address;
    },

    async send(reply) {
      const refusal = await refusalBeforeSending(reply, () => isInboxConnected(db, "local"));
      if (refusal) return refusal;
      const sent = await queueLocalMessage({
        db,
        message: {
          threadId: reply.threadId,
          labels: ["SENT"],
          fromHeader: address,
          toAddress: reply.to,
          subject: reply.subject,
          textBody: reply.body,
          htmlBody: null,
          internalDate: now(),
          rfcMessageId: `<${randomUUIDv7()}@${address.split("@")[1]}>`,
          inReplyTo: reply.inReplyTo,
          references: reply.references,
          actionId: reply.actionId,
        },
      });
      return { ok: true, ...sent };
    },

    async getSentInternalDate(messageId) {
      const [row] = await db
        .select({ internalDate: localInboxMessages.internalDate })
        .from(localInboxMessages)
        .where(eq(localInboxMessages.gmailMessageId, messageId));
      return row?.internalDate ?? null;
    },

    async listThreadActionIds(threadId) {
      return db
        .select({ messageId: localInboxMessages.gmailMessageId, actionId: localInboxMessages.actionId })
        .from(localInboxMessages)
        .where(eq(localInboxMessages.gmailThreadId, threadId))
        .orderBy(asc(localInboxMessages.seq));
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

/** One message for the local mailbox, carrying what a parsed Gmail message carries. */
export interface LocalMailboxMessage {
  threadId: string;
  labels: string[];
  /** The raw `From:` header. */
  fromHeader: string;
  /** The raw `To:` header, one address or a list. */
  toAddress: string;
  subject: string;
  textBody: string | null;
  htmlBody: string | null;
  internalDate: Date;
  rfcMessageId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  autoSubmitted?: string | null;
  precedence?: string | null;
  /** The `List-Id` header. */
  listId?: string | null;
  /** The `List-Unsubscribe` header. */
  listUnsubscribe?: string | null;
  attachmentCount?: number;
  /** The `X-Action-Id` header. */
  actionId?: string | null;
}

/** Puts a message in the local mailbox for the next sync to pick up, with a new Gmail-style message id. */
export async function queueLocalMessage(input: {
  db: Db;
  message: LocalMailboxMessage;
}): Promise<{ messageId: string; threadId: string }> {
  const { message } = input;
  const messageId = `local-message-${randomUUIDv7()}`;
  await input.db.insert(localInboxMessages).values({
    gmailMessageId: messageId,
    gmailThreadId: message.threadId,
    labels: message.labels,
    fromHeader: message.fromHeader,
    toAddress: message.toAddress,
    subject: message.subject,
    textBody: message.textBody,
    htmlBody: message.htmlBody,
    internalDate: message.internalDate,
    rfcMessageId: message.rfcMessageId ?? null,
    inReplyTo: message.inReplyTo ?? null,
    references: message.references ?? null,
    autoSubmitted: message.autoSubmitted ?? null,
    precedence: message.precedence ?? null,
    listId: message.listId ?? null,
    listUnsubscribe: message.listUnsubscribe ?? null,
    attachmentCount: message.attachmentCount ?? 0,
    actionId: message.actionId ?? null,
  });
  return { messageId, threadId: message.threadId };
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
  const references = [email.thread?.references, email.thread?.inReplyTo].filter(Boolean).join(" ") || null;
  return queueLocalMessage({
    db: input.db,
    message: {
      threadId: email.thread?.threadId ?? `local-thread-${id}`,
      labels: ["INBOX"],
      fromHeader: formatAddressHeader(email.fromAddress, email.fromName),
      toAddress: normaliseAddress(input.inboxAddress),
      subject: email.subject,
      textBody: email.body,
      htmlBody: null,
      internalDate: input.now,
      rfcMessageId: `<${id}@${domain}>`,
      inReplyTo: email.thread?.inReplyTo ?? null,
      references,
    },
  });
}
