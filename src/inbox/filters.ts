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
  /** Mail we sent, in a thread that isn't a Ticket. */
  "outbound_unknown_thread",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export type MessageRoute =
  | { route: "inbound"; from: ParsedAddress }
  | { route: "outbound"; from: ParsedAddress }
  | { route: "skip"; reason: Exclude<SkipReason, "outbound_unknown_thread"> };

const BULK_PRECEDENCE = new Set(["bulk", "list", "junk"]);
const BOUNCE_SENDERS = new Set(["mailer-daemon", "postmaster"]);

/**
 * Decides what ingestion does with a message, in this order: spam is skipped; mail from the Inbox
 * address labelled SENT takes the outbound path; anything else outside INBOX is skipped; then
 * auto-replies, bulk and list mail, and bounces are skipped. Addresses are compared parsed.
 */
export function routeMessage(message: ParsedMessage, inboxAddress: string): MessageRoute {
  const labels = new Set(message.labels);
  if (labels.has("SPAM")) return { route: "skip", reason: "spam" };
  // Normalised again here, so the compare holds whatever an adapter hands over.
  const from = message.from && { address: normaliseAddress(message.from.address), name: message.from.name };
  const ours = from !== null && from.address === normaliseAddress(inboxAddress);
  if (ours && labels.has("SENT")) return { route: "outbound", from };
  if (!labels.has("INBOX")) return { route: "skip", reason: "not_inbox" };
  if (from === null) return { route: "skip", reason: "no_sender" };
  if (ours) return { route: "skip", reason: "own_address" };

  const autoSubmitted = message.autoSubmitted?.trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return { route: "skip", reason: "auto_submitted" };
  const precedence = message.precedence?.trim().toLowerCase();
  if (precedence && BULK_PRECEDENCE.has(precedence)) return { route: "skip", reason: "bulk" };
  if (BOUNCE_SENDERS.has(from.address.split("@")[0]!)) return { route: "skip", reason: "bounce" };
  return { route: "inbound", from };
}
