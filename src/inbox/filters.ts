import { normaliseAddress, type ParsedAddress, type ParsedMessage } from "./adapter";

/** Why ingestion left a message out. Sync counts each one. */
export const SKIP_REASONS = [
  "spam",
  "not_inbox",
  /** Our own address, but not a message we sent: it never becomes a Ticket. */
  "own_address",
  "auto_submitted",
  "bulk",
  "bounce",
  /** The `From:` header holds no address. */
  "no_sender",
  /** A newsletter or mailing list: it carries a `List-Id` or `List-Unsubscribe` header. */
  "list_mail",
  /** The sender's address says replies go nowhere, like `noreply@` or `do-not-reply@`. */
  "no_reply_sender",
  /** Mail we sent, in a thread that isn't a Ticket. */
  "outbound_unknown_thread",
  /** With `INBOX_ONLY_TO` set: not sent to that address, in a thread that isn't a Ticket. */
  "not_to_support_address",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export type MessageRoute =
  | { route: "inbound"; from: ParsedAddress; knownThreadOnly?: true }
  | { route: "outbound"; from: ParsedAddress }
  | { route: "skip"; reason: Exclude<SkipReason, "outbound_unknown_thread" | "not_to_support_address"> };

/** The Inbox as the filters see it. */
export interface FilterInbox {
  address: string;
  /** `INBOX_ONLY_TO`: when set, only mail sent to this address opens a Ticket. */
  onlyTo?: string | null;
}

const BULK_PRECEDENCE = new Set(["bulk", "list", "junk"]);
const BOUNCE_SENDERS = new Set(["mailer-daemon", "postmaster"]);
/** Only local parts that say outright that no one reads replies; `notifications@` or `mailer@` could be a customer. */
const NO_REPLY_SENDERS = new Set(["noreply", "no-reply", "no_reply", "donotreply", "do-not-reply", "do_not_reply"]);

const hasValue = (header: string | null): boolean => header !== null && header.trim() !== "";

/** The local part without any `+tag`. */
const mailbox = (address: string): string => address.split("@")[0]!.split("+")[0]!;

/**
 * Decides what ingestion does with a message, in this order: spam is skipped; mail from the Inbox
 * address labelled SENT takes the outbound path; anything else outside INBOX is skipped; then
 * auto-replies, bulk and list mail, no-reply senders and bounces are skipped. Last, with a support
 * address set, mail not sent to it comes back `knownThreadOnly`: ingestion lets it in only into a
 * thread that is already a Ticket, so a customer answering our reply (which reaches the account's
 * own address) still gets in. Addresses are compared parsed.
 */
export function routeMessage(message: ParsedMessage, inbox: FilterInbox): MessageRoute {
  const labels = new Set(message.labels);
  if (labels.has("SPAM")) return { route: "skip", reason: "spam" };
  // Normalised again here, so the compare holds whatever an adapter hands over.
  const from = message.from && { address: normaliseAddress(message.from.address), name: message.from.name };
  const ours = from !== null && from.address === normaliseAddress(inbox.address);
  if (ours && labels.has("SENT")) return { route: "outbound", from };
  if (!labels.has("INBOX")) return { route: "skip", reason: "not_inbox" };
  if (from === null) return { route: "skip", reason: "no_sender" };
  if (ours) return { route: "skip", reason: "own_address" };

  const autoSubmitted = message.autoSubmitted?.trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return { route: "skip", reason: "auto_submitted" };
  const precedence = message.precedence?.trim().toLowerCase();
  if (precedence && BULK_PRECEDENCE.has(precedence)) return { route: "skip", reason: "bulk" };
  if (hasValue(message.listId) || hasValue(message.listUnsubscribe)) return { route: "skip", reason: "list_mail" };
  if (NO_REPLY_SENDERS.has(mailbox(from.address))) return { route: "skip", reason: "no_reply_sender" };
  if (BOUNCE_SENDERS.has(from.address.split("@")[0]!)) return { route: "skip", reason: "bounce" };

  const onlyTo = inbox.onlyTo ? normaliseAddress(inbox.onlyTo) : null;
  if (onlyTo !== null && !message.recipients.some((r) => normaliseAddress(r) === onlyTo)) {
    return { route: "inbound", from, knownThreadOnly: true };
  }
  return { route: "inbound", from };
}
