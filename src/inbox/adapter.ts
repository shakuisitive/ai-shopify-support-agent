import type { InboxAdapterKind } from "../db/schema";

/**
 * One email as an Inbox adapter hands it to ingestion, whatever it came from (Gmail, the local
 * test inbox). Addresses are already parsed out of the headers.
 */
export interface ParsedMessage {
  gmailMessageId: string;
  gmailThreadId: string;
  labels: string[];
  /** Parsed from the `From:` header; null when it holds no address. `Reply-To` and `Return-Path` are never read. */
  from: ParsedAddress | null;
  /** The `Auto-Submitted` header, as sent. */
  autoSubmitted: string | null;
  /** The `Precedence` header, as sent. */
  precedence: string | null;
  /** The `List-Id` header, as sent. */
  listId: string | null;
  /** The `List-Unsubscribe` header, as sent. */
  listUnsubscribe: string | null;
  /** Every address in `To`, `Cc` and `Delivered-To`, parsed and normalised, each once. */
  recipients: string[];
  /** Gmail's `internalDate`: the time of record. */
  internalDate: Date;
  /** The RFC `Message-ID` header. */
  rfcMessageId: string | null;
  references: string | null;
  subject: string;
  /** The `text/plain` part, if any. */
  text: string | null;
  /** The `text/html` part, if any. */
  html: string | null;
  /** Parts with a filename or attachment id. Counted, never fetched. */
  attachmentCount: number;
  /** The `X-Action-Id` header our own sends carry. */
  actionId: string | null;
}

export interface ParsedAddress {
  /** Trimmed and lowercased, `+tags` kept. */
  address: string;
  name: string | null;
}

/** One message added to the Inbox since a history point. */
export interface InboxChange {
  messageId: string;
  threadId: string;
  labels: string[];
}

export type ChangesSince =
  | { kind: "changes"; changes: InboxChange[]; historyPoint: string }
  /** The history point is too old to read changes after; the caller resyncs. */
  | { kind: "history_expired" };

/** Inbox messages for a resync, and whether the list stopped at `INBOX_RESYNC_MAX_PAGES` with more left. */
export interface RecentInbox {
  changes: InboxChange[];
  capped: boolean;
}

/** A plain-text reply into a thread. Build it for a Ticket with `replyArguments`. */
export interface SendInput {
  threadId: string;
  /** The customer's address, from the latest inbound Message's `From:`. */
  to: string;
  subject: string;
  inReplyTo: string | null;
  references: string | null;
  body: string;
  /** Sent as `X-Action-Id`, so reconcile can find the reply in the thread. */
  actionId: string;
}

/** The Gmail ids of a sent reply. */
export interface SentReply {
  messageId: string;
  threadId: string;
}

export type SendResult =
  | ({ ok: true } & SentReply)
  /** `clear`: refused before sending. `unclear`: may or may not have gone out. */
  | { ok: false; kind: "clear" | "unclear" | "disconnected" };

/** Everything the module needs from the Inbox. `INBOX_ADAPTER` picks Gmail or the local one. */
export interface InboxAdapter {
  /** Which Inbox this reads, so a sync never reads an Inbox recorded for the other adapter. */
  readonly kind: InboxAdapterKind;
  listChangesSince(historyPoint: string): Promise<ChangesSince>;
  /**
   * Inbox messages newer than `since`, for the resync after `history_expired`. Their labels are
   * a guess from the query; only the labels `getMessage` returns are to be filtered on.
   */
  listRecentInbox(since: Date): Promise<RecentInbox>;
  getMessage(messageId: string): Promise<ParsedMessage | { gone: true }>;
  currentHistoryPoint(): Promise<string>;
  profileAddress(): Promise<string>;
  /**
   * Sends a reply into its thread. Refuses with `disconnected` without trying while the Inbox isn't
   * connected, and marks it disconnected when Google refuses the grant. Never throws for Gmail's answers.
   */
  send(input: SendInput): Promise<SendResult>;
  /** A sent message's `internalDate`, or null when it no longer exists. Reads throw {@link InboxAdapterError}. */
  getSentInternalDate(messageId: string): Promise<Date | null>;
  /** A thread's messages, oldest first, with their `X-Action-Id`; empty for an unknown thread. */
  listThreadActionIds(threadId: string): Promise<{ messageId: string; actionId: string | null }[]>;
}

/** The reading half, which is all a sync uses. */
export type InboxReader = Pick<
  InboxAdapter,
  "kind" | "listChangesSince" | "listRecentInbox" | "getMessage" | "currentHistoryPoint" | "profileAddress"
>;

/** Trimmed and lowercased; `+tags` are kept. */
export function normaliseAddress(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * Why an Inbox call failed. `disconnected`: the stored grant is revoked or unreadable, so only a
 * reconnect helps. `transient`: a network error, timeout, 5xx or rate limit; the next poll retries.
 * `unexpected`: any other refusal or an answer of the wrong shape.
 */
export type InboxFailureKind = "disconnected" | "transient" | "unexpected";

/** Thrown by an adapter's reads. The message names only the kind, never a token, address or id. */
export class InboxAdapterError extends Error {
  readonly kind: InboxFailureKind;
  constructor(kind: InboxFailureKind) {
    super(`Inbox read failed: ${kind}`);
    this.name = "InboxAdapterError";
    this.kind = kind;
  }
}
