import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/db";
import { messages, tickets, type MessageDirection, type TicketStatus, type WithdrawalReason } from "../db/schema";
import type { ParsedMessage } from "./adapter";
import { messageBody } from "./body";
import { routeMessage, type FilterInbox, type SkipReason } from "./filters";
import { recordTicketOpened, transitionTicketStatus } from "./status";
import { looksLikeUuid } from "./ticket-id";

export type IngestResult =
  | { kind: "ingested"; direction: MessageDirection; ticketId: string; messageId: string; newTicket: boolean }
  /** The Gmail message id is already stored, or the Message-ID header is already on the same Ticket. */
  | { kind: "duplicate" }
  | { kind: "skipped"; reason: SkipReason };

/**
 * An Operator's reply from Gmail leaves these as they are: a send is going out, the Ticket is done,
 * or it is already answered.
 */
const KEPT_ON_OPERATOR_REPLY: readonly TicketStatus[] = ["executing", "closed", "answered"];

class AlreadyStored extends Error {}

/** What new activity on a Ticket is: a customer's new Message, or an Operator's reply typed in Gmail. */
export type ActivityKind = Extract<WithdrawalReason, "new_message" | "operator_reply">;

/**
 * Called inside the transaction that stores the Message, with that transaction as `db`, while the
 * Ticket's row is locked. A throw rolls the Message back with it.
 */
export type OnActivity = (input: { db: Db; ticketId: string; because: ActivityKind; now: Date }) => Promise<void>;

/**
 * The one write path for every source of mail: Gmail sync, the local adapter, the Simulate form
 * and fixtures. Spam, mail outside the Inbox, auto-replies, bulk and list mail, no-reply senders, bounces and our own
 * address's unsent mail are skipped (see {@link routeMessage}). With a support address set, mail
 * not sent to it is skipped unless its thread is already a Ticket.
 *
 * A customer email in a new thread opens a Ticket in `processing`; one in a known thread adds a
 * Message and moves the Ticket back to `processing`. Every new inbound Message is unprocessed.
 * Opening a Ticket and every status change it makes leave a `ticket_status` audit entry in the
 * same transaction.
 *
 * Mail we sent is stored as an outbound Message, only in a thread that is already a Ticket. With
 * an `X-Action-Id` it is one of our own sends and keeps that Action id. Without one it is an
 * Operator's reply typed in Gmail, which marks the Ticket `answered` unless it is `executing` or
 * `closed` (or already `answered`). Only our sender sets that header, so a malformed one still means
 * a reply reached the customer, and it is treated as an Operator's reply. A Gmail message id seen before is
 * ignored, and so is a Message-ID header already stored on the same Ticket.
 *
 * A new customer Message and an Operator's reply from Gmail are new activity: `onActivity` runs
 * for them in the same transaction. One of our own sends coming back is not.
 */
export async function ingestMessage(input: {
  db: Db;
  message: ParsedMessage;
  inbox: FilterInbox;
  /** `INBOX_BODY_MAX_CHARS`: the cap on a Message's new content. */
  bodyMaxChars: number;
  now: Date;
  onActivity: OnActivity;
}): Promise<IngestResult> {
  const { message, now } = input;
  const route = routeMessage(message, input.inbox);
  if (route.route === "skip") return { kind: "skipped", reason: route.reason };
  const { from } = route;
  const direction = route.route;
  const body = messageBody({ text: message.text, html: message.html, maxChars: input.bodyMaxChars });
  const actionId = direction === "outbound" && message.actionId && looksLikeUuid(message.actionId) ? message.actionId : null;

  try {
    return await input.db.transaction(async (tx) => {
      const [stored] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.gmailMessageId, message.gmailMessageId));
      if (stored) return { kind: "duplicate" } as const;

      // Locked, so no other status change lands between reading the status and moving it on.
      let [ticket] = await tx
        .select({ id: tickets.id, status: tickets.status })
        .from(tickets)
        .where(eq(tickets.gmailThreadId, message.gmailThreadId))
        .for("update");
      const newTicket = !ticket;
      // Gmail can expose one email under two message ids; its Message-ID header is the same.
      if (ticket && message.rfcMessageId) {
        const [sameEmail] = await tx
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.ticketId, ticket.id), eq(messages.rfcMessageId, message.rfcMessageId)))
          .limit(1);
        if (sameEmail) return { kind: "duplicate" } as const;
      }
      if (!ticket) {
        if (direction === "outbound") return { kind: "skipped", reason: "outbound_unknown_thread" } as const;
        if (route.route === "inbound" && route.knownThreadOnly) return { kind: "skipped", reason: "not_to_support_address" } as const;
        [ticket] = await tx
          .insert(tickets)
          .values({
            gmailThreadId: message.gmailThreadId,
            subject: message.subject,
            customerEmail: from.address,
            customerName: from.name,
            createdAt: message.internalDate,
            status: "processing",
            statusChangedAt: now,
            statusChangedBy: "ingestion",
            lastMessageAt: message.internalDate,
          })
          .returning({ id: tickets.id, status: tickets.status });
        await recordTicketOpened({ db: tx, ticketId: ticket!.id, now });
      }
      const { id: ticketId, status: statusBefore } = ticket!;

      const [inserted] = await tx
        .insert(messages)
        .values({
          ticketId,
          gmailMessageId: message.gmailMessageId,
          direction,
          fromAddress: from.address,
          fromName: from.name,
          internalDate: message.internalDate,
          rfcMessageId: message.rfcMessageId,
          references: message.references,
          subject: message.subject,
          fullText: body.fullText,
          newContent: body.newContent,
          bodyTruncated: body.bodyTruncated,
          attachmentCount: message.attachmentCount,
          actionId,
        })
        .onConflictDoNothing({ target: messages.gmailMessageId })
        .returning({ id: messages.id });
      // Another sync stored it between the check above and this insert; undo the new Ticket too.
      if (!inserted) throw new AlreadyStored();

      await tx
        .update(tickets)
        .set({
          lastMessageAt: sql`greatest(${tickets.lastMessageAt}, ${message.internalDate.toISOString()}::timestamptz)`,
          waitingSince: sql`(
            select min(m.internal_date) from ${messages} m
            where m.ticket_id = ${tickets.id} and m.direction = 'inbound'
              and m.internal_date > coalesce(
                (select max(o.internal_date) from ${messages} o
                 where o.ticket_id = ${tickets.id} and o.direction = 'outbound'),
                '-infinity'::timestamptz)
          )`,
        })
        .where(eq(tickets.id, ticketId));

      const to = nextStatus(direction, actionId, statusBefore);
      if (to) {
        const moved = await transitionTicketStatus({
          db: tx,
          ticketId,
          from: statusBefore,
          to,
          actor: { by: "ingestion" },
          now,
        });
        // The row is locked, so this only fails if the transition table stops allowing it.
        if (!moved.changed) throw new Error(`could not move a Ticket from ${statusBefore} to ${to}`);
      }

      const activity = activityOf(direction, actionId);
      if (activity) await input.onActivity({ db: tx, ticketId, because: activity, now });

      return { kind: "ingested", direction, ticketId, messageId: inserted.id, newTicket } as const;
    });
  } catch (e) {
    if (e instanceof AlreadyStored) return { kind: "duplicate" };
    throw e;
  }
}

/** The new activity a stored Message is, or null for one of our own sends coming back. */
function activityOf(direction: MessageDirection, actionId: string | null): ActivityKind | null {
  if (direction === "inbound") return "new_message";
  return actionId === null ? "operator_reply" : null;
}

/** The status a new Message moves its Ticket to, or null to leave it. */
function nextStatus(
  direction: MessageDirection,
  actionId: string | null,
  current: TicketStatus,
): TicketStatus | null {
  if (direction === "inbound") return current === "processing" ? null : "processing";
  if (actionId !== null) return null;
  return KEPT_ON_OPERATOR_REPLY.includes(current) ? null : "answered";
}
