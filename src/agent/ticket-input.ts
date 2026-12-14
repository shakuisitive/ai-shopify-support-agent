import type { AgentConfig } from "./config";
import type { ReasonCode } from "./result";

export interface TicketMessage {
  direction: "inbound" | "outbound";
  /** The Message text with quoted history already removed. */
  newContent: string;
  hasAttachment: boolean;
  bodyTruncated: boolean;
}

/** What Inbox and tickets (or an eval case) supplies. Holds no dates except `otherOpenTickets`. */
export interface TicketInput {
  ticketId: string;
  senderEmail: string;
  /** Oldest first. */
  messages: TicketMessage[];
  /** Other open Tickets from the same sender, with their creation instants. */
  otherOpenTickets: { createdAt: Date }[];
}

/** Facts read from the full TicketInput, so the cap cannot change them. */
export interface TicketFacts {
  inboundCount: number;
  hasAttachment: boolean;
  bodyTruncated: boolean;
}

export function readTicketFacts(ticket: Pick<TicketInput, "messages">): TicketFacts {
  return {
    inboundCount: ticket.messages.filter((m) => m.direction === "inbound").length,
    hasAttachment: ticket.messages.some((m) => m.hasAttachment),
    bodyTruncated: ticket.messages.some((m) => m.bodyTruncated),
  };
}

export interface CappedHistory {
  /** Oldest first, each whole. */
  messages: TicketMessage[];
  droppedCount: number;
  /** `[N earlier messages not shown]`, or null when nothing was dropped. The only count in the output. */
  marker: string | null;
  /** `history_truncated` when anything was dropped. */
  floorCodes: ReasonCode[];
}

export function earlierMessagesMarker(count: number): string {
  return `[${count} earlier messages not shown]`;
}

/**
 * Keeps the newest Messages whole while they fit the message and character limits. The newest inbound
 * Message is always kept, even alone over the character limit, along with anything newer than it.
 */
export function capHistory(messages: readonly TicketMessage[], limits: AgentConfig["historyCap"]): CappedHistory {
  let start = messages.length;
  let chars = 0;
  while (start > 0) {
    const next = messages[start - 1]!;
    if (messages.length - start >= limits.messages || chars + next.newContent.length > limits.chars) break;
    chars += next.newContent.length;
    start -= 1;
  }

  const newestInbound = messages.findLastIndex((m) => m.direction === "inbound");
  if (newestInbound !== -1 && newestInbound < start) start = newestInbound;

  const droppedCount = start;
  return {
    messages: messages.slice(start),
    droppedCount,
    marker: droppedCount > 0 ? earlierMessagesMarker(droppedCount) : null,
    floorCodes: droppedCount > 0 ? ["history_truncated"] : [],
  };
}
