/**
 * One email as an Inbox adapter hands it to ingestion, whatever it came from (Gmail, the local
 * mailbox). Addresses are already parsed out of the headers.
 */
export interface ParsedMessage {
  gmailMessageId: string;
  gmailThreadId: string;
  labels: string[];
  from: { address: string; name: string | null };
  /** Gmail's `internalDate`: the time of record. */
  internalDate: Date;
  /** The RFC `Message-ID` header. */
  rfcMessageId: string | null;
  references: string | null;
  subject: string;
  text: string;
  attachmentCount: number;
}

/** One message added to the mailbox since a history point. */
export interface MailboxChange {
  messageId: string;
  threadId: string;
  labels: string[];
}

export type ChangesSince =
  | { kind: "changes"; changes: MailboxChange[]; historyPoint: string }
  /** The history point is too old to read changes after; the caller resyncs. */
  | { kind: "history_expired" };

export type SendResult =
  | { ok: true; messageId: string; threadId: string }
  /** `clear`: refused before sending. `unclear`: may or may not have gone out. */
  | { ok: false; kind: "clear" | "unclear" | "disconnected" };

/** Everything the module needs from a mailbox. `INBOX_ADAPTER` picks Gmail or the local one. */
export interface InboxAdapter {
  listChangesSince(historyPoint: string): Promise<ChangesSince>;
  /** Inbox messages newer than `since`, for the resync after `history_expired`. */
  listRecentInbox(since: Date): Promise<MailboxChange[]>;
  getMessage(messageId: string): Promise<ParsedMessage | { gone: true }>;
  currentHistoryPoint(): Promise<string>;
  profileAddress(): Promise<string>;
  send(input: {
    threadId: string;
    to: string;
    subject: string;
    inReplyTo: string | null;
    references: string | null;
    body: string;
    actionId: string;
  }): Promise<SendResult>;
  getSentInternalDate(messageId: string): Promise<Date | null>;
  listThreadActionIds(threadId: string): Promise<{ messageId: string; actionId: string | null }[]>;
}

/** The reading half, which is all a sync uses. */
export type InboxReader = Pick<
  InboxAdapter,
  "listChangesSince" | "getMessage" | "currentHistoryPoint" | "profileAddress"
>;

/** Trimmed and lowercased; `+tags` are kept. */
export function normaliseAddress(address: string): string {
  return address.trim().toLowerCase();
}
