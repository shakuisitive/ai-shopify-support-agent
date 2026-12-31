import { asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import type { ReasonCode, Route } from "../agent/result";
import type { StatusReasonCode } from "./status";
import type { Db } from "../db/db";
import { messages, operators, tickets, type MessageDirection, type StatusActor, type TicketStatus } from "../db/schema";
import { looksLikeTicketId } from "./ticket-id";
import { latestRouteForTickets } from "../ledger/runs";
import { REASON_TEXT } from "./reason-text";

export interface TicketRow {
  id: string;
  customerName: string | null;
  customerEmail: string;
  subject: string;
  status: TicketStatus;
  lastMessageAt: Date;
}

const ticketRowColumns = {
  id: tickets.id,
  customerName: tickets.customerName,
  customerEmail: tickets.customerEmail,
  subject: tickets.subject,
  status: tickets.status,
  lastMessageAt: tickets.lastMessageAt,
};

/** The queues in the sidebar, in the order they're shown. */
export const QUEUES = ["awaiting_approval", "needs_operator", "answered", "all"] as const;
export type Queue = (typeof QUEUES)[number];

/** The statuses each queue holds; `all` holds every status, `processing` and `closed` included. */
const QUEUE_STATUSES: Record<Exclude<Queue, "all">, readonly TicketStatus[]> = {
  awaiting_approval: ["awaiting_approval"],
  needs_operator: ["needs_operator"],
  answered: ["answered", "executing"],
};

/** The queue a Ticket in this status shows up in, besides All tickets. */
export function queueOfStatus(status: TicketStatus): Queue {
  for (const queue of QUEUES) {
    if (queue !== "all" && QUEUE_STATUSES[queue].includes(status)) return queue;
  }
  return "all";
}

/** How many Tickets each queue holds. */
export async function queueCounts(input: { db: Db }): Promise<Record<Queue, number>> {
  const rows = await input.db.select({ status: tickets.status, count: count() }).from(tickets).groupBy(tickets.status);
  const counts: Record<Queue, number> = { awaiting_approval: 0, needs_operator: 0, answered: 0, all: 0 };
  for (const row of rows) {
    counts.all += row.count;
    const queue = queueOfStatus(row.status);
    if (queue !== "all") counts[queue] += row.count;
  }
  return counts;
}

// Rows come back in the order the reason wording is written, so Needs you reads the same everywhere.
const WORDING_ORDER = new Map(Object.keys(REASON_TEXT).map((code, index) => [code, index]));

/**
 * The Tickets in `needs_operator` counted by why they're there: the Run's Escalate code for an
 * escalation, or the Ticket's own reason (rejected, a failed change, ...). Most first, ties in the
 * Reason code wording's order.
 */
export async function needsOperatorByReason(input: { db: Db }): Promise<{ code: StatusReasonCode; count: number }[]> {
  const rows = await input.db
    .select({ code: tickets.statusReasonCode, count: count() })
    .from(tickets)
    .where(eq(tickets.status, "needs_operator"))
    .groupBy(tickets.statusReasonCode);
  const order = (code: string) => WORDING_ORDER.get(code) ?? WORDING_ORDER.size;
  return rows
    // The table requires a reason for `needs_operator`, and only the status transition writes it, with a typed code.
    .map((row) => ({ code: row.code as StatusReasonCode, count: row.count }))
    .sort((a, b) => b.count - a.count || order(a.code) - order(b.code));
}

export interface TicketListRow extends TicketRow {
  /** When the oldest unanswered customer Message arrived; null once the store has replied. */
  waitingSince: Date | null;
  /** The Route of the Ticket's latest Run; null before its first Run or when that Run errored. */
  route: Route | null;
  /** The latest Run's Reason codes, then the Ticket's own reason while it needs the Operator. */
  reasonCodes: StatusReasonCode[];
}

/**
 * The Reason codes a Ticket shows: its latest Run's, then the Ticket's own reason (rejected,
 * reopened, ...) while it is in `needs_operator`, unless the Run already gave that code.
 */
export function shownReasonCodes(input: {
  status: TicketStatus;
  statusReasonCode: StatusReasonCode | null;
  runCodes: readonly ReasonCode[];
}): StatusReasonCode[] {
  const codes: StatusReasonCode[] = [...input.runCodes];
  const own = input.status === "needs_operator" ? input.statusReasonCode : null;
  if (own !== null && !codes.includes(own)) codes.push(own);
  return codes;
}

/**
 * The Tickets in a queue, longest-waiting first, then Tickets with nothing waiting, latest Message
 * first, each with its latest Run's Route and Reason codes. `routeFilter` keeps only the Tickets
 * whose latest Run took that Route, so a Ticket with no Run (or an errored one) shows only under
 * every route.
 */
export async function listTickets(input: {
  db: Db;
  queue?: Queue;
  routeFilter?: "all" | Route;
}): Promise<TicketListRow[]> {
  const queue = input.queue ?? "all";
  const routeFilter = input.routeFilter ?? "all";
  const rows = await input.db
    .select({ ...ticketRowColumns, waitingSince: tickets.waitingSince, statusReasonCode: tickets.statusReasonCode })
    .from(tickets)
    .where(queue === "all" ? undefined : inArray(tickets.status, QUEUE_STATUSES[queue]))
    .orderBy(sql`${tickets.waitingSince} asc nulls last`, desc(tickets.lastMessageAt), desc(tickets.id));
  const latest = await latestRouteForTickets({ db: input.db, ticketIds: rows.map((row) => row.id) });
  return rows
    .map(({ statusReasonCode, ...row }) => {
      const run = latest.get(row.id);
      return {
        ...row,
        route: run?.route ?? null,
        reasonCodes: shownReasonCodes({
          status: row.status,
          // Only the status transition function writes this column, and it takes a typed code.
          statusReasonCode: statusReasonCode as StatusReasonCode | null,
          runCodes: run?.reasonCodes ?? [],
        }),
      };
    })
    .filter((row) => routeFilter === "all" || row.route === routeFilter);
}

export interface TicketThread {
  ticket: TicketRow & {
    createdAt: Date;
    waitingSince: Date | null;
    /** Why the Ticket is in `needs_operator`; null in every other status. */
    statusReasonCode: StatusReasonCode | null;
    statusChangedAt: Date;
    statusChangedBy: StatusActor;
    statusChangedByOperatorId: string | null;
    /** The Operator who made the last status change, or null for a system change. */
    statusChangedByOperatorName: string | null;
    /** The Route of the Ticket's latest Run; null until agent runs exist. */
    route: Route | null;
    /** The latest Run's Reason codes; the Ticket's own reason is `statusReasonCode`. Empty until agent runs exist. */
    reasonCodes: ReasonCode[];
    /** The latest Run's one-line summary of what the customer wants; null until agent runs exist. */
    summary: string | null;
  };
  /** Oldest first. */
  messages: {
    id: string;
    direction: MessageDirection;
    fromAddress: string;
    fromName: string | null;
    internalDate: Date;
    /** The text with quoted history removed, capped. */
    newContent: string;
    /** Every word of the email, up to the stored ceiling. */
    fullText: string;
    /** Whether `newContent` was cut at the body cap. */
    bodyTruncated: boolean;
    attachmentCount: number;
    /** The Action that sent it, for our own sends; null for customer mail and an Operator's Gmail reply. */
    actionId: string | null;
    processedAt: Date | null;
  }[];
}

/** A Ticket and its Messages, or null for an unknown or malformed id. */
export async function getTicketThread(input: { db: Db; ticketId: string }): Promise<TicketThread | null> {
  if (!looksLikeTicketId(input.ticketId)) return null;
  const [ticket] = await input.db
    .select({
      ...ticketRowColumns,
      createdAt: tickets.createdAt,
      waitingSince: tickets.waitingSince,
      statusReasonCode: tickets.statusReasonCode,
      statusChangedAt: tickets.statusChangedAt,
      statusChangedBy: tickets.statusChangedBy,
      statusChangedByOperatorId: tickets.statusChangedByOperatorId,
      statusChangedByOperatorName: operators.name,
    })
    .from(tickets)
    .leftJoin(operators, eq(operators.id, tickets.statusChangedByOperatorId))
    .where(eq(tickets.id, input.ticketId));
  if (!ticket) return null;
  const rows = await input.db
    .select({
      id: messages.id,
      direction: messages.direction,
      fromAddress: messages.fromAddress,
      fromName: messages.fromName,
      internalDate: messages.internalDate,
      newContent: messages.newContent,
      fullText: messages.fullText,
      bodyTruncated: messages.bodyTruncated,
      attachmentCount: messages.attachmentCount,
      actionId: messages.actionId,
      processedAt: messages.processedAt,
    })
    .from(messages)
    .where(eq(messages.ticketId, ticket.id))
    .orderBy(asc(messages.internalDate), asc(messages.id));
  return {
    ticket: {
      ...ticket,
      // Only the status transition function writes this column, and it takes a typed code.
      statusReasonCode: ticket.statusReasonCode as StatusReasonCode | null,
      route: null,
      reasonCodes: [],
      summary: null,
    },
    messages: rows,
  };
}

/** The latest Message's threading headers, for a reply in the same thread. */
export async function latestThreadingHeaders(input: { db: Db; ticketId: string }): Promise<{
  gmailThreadId: string;
  rfcMessageId: string | null;
  references: string | null;
} | null> {
  if (!looksLikeTicketId(input.ticketId)) return null;
  const [row] = await input.db
    .select({
      gmailThreadId: tickets.gmailThreadId,
      rfcMessageId: messages.rfcMessageId,
      references: messages.references,
    })
    .from(tickets)
    .innerJoin(messages, eq(messages.ticketId, tickets.id))
    .where(eq(tickets.id, input.ticketId))
    .orderBy(desc(messages.internalDate), desc(messages.id))
    .limit(1);
  return row ?? null;
}
