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

export type SendResult =
  | { ok: true; messageId: string; threadId: string }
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
