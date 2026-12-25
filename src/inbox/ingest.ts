import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/db";
import { messages, tickets } from "../db/schema";
import { normaliseAddress, type ParsedMessage } from "./adapter";
import { transitionTicketStatus } from "./status";

export type IngestResult =
  | { kind: "ingested"; ticketId: string; messageId: string; newTicket: boolean }
  /** The Gmail message id is already stored. */
  | { kind: "duplicate" }
  /** Mail from the Inbox in a thread that isn't a Ticket. */
  | { kind: "skipped"; reason: "outbound_unknown_thread" };

class AlreadyStored extends Error {}

/**
 * The one write path for every source of mail: Gmail sync, the local adapter, the Simulate form
 * and fixtures. A customer email in a new thread opens a Ticket in `processing`; one in a known
 * thread adds a Message and moves the Ticket back to `processing`. Mail from the Inbox's own
 * address is stored as an outbound Message on its Ticket and changes no status. Every new inbound
 * Message is unprocessed. A Gmail message id seen before is ignored.
 */
export async function ingestMessage(input: {
  db: Db;
  message: ParsedMessage;
  inbox: { address: string };
  now: Date;
}): Promise<IngestResult> {
  const { message, now } = input;
  const from = normaliseAddress(message.from.address);
  const direction = from === normaliseAddress(input.inbox.address) ? "outbound" : "inbound";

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
      if (!ticket) {
        if (direction === "outbound") return { kind: "skipped", reason: "outbound_unknown_thread" } as const;
        [ticket] = await tx
          .insert(tickets)
          .values({
            gmailThreadId: message.gmailThreadId,
            subject: message.subject,
            customerEmail: from,
            customerName: message.from.name,
            createdAt: message.internalDate,
            status: "processing",
            statusChangedAt: now,
            statusChangedBy: "ingestion",
            lastMessageAt: message.internalDate,
          })
          .returning({ id: tickets.id, status: tickets.status });
      }
      const { id: ticketId, status: statusBefore } = ticket!;

      const [inserted] = await tx
        .insert(messages)
        .values({
          ticketId,
          gmailMessageId: message.gmailMessageId,
          direction,
          fromAddress: from,
          fromName: message.from.name,
          internalDate: message.internalDate,
          rfcMessageId: message.rfcMessageId,
          references: message.references,
          subject: message.subject,
          fullText: message.text,
          newContent: message.text,
          attachmentCount: message.attachmentCount,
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

      if (direction === "inbound" && statusBefore !== "processing") {
        const moved = await transitionTicketStatus({
          db: tx,
          ticketId,
          from: statusBefore,
          to: "processing",
          actor: { by: "ingestion" },
          now,
        });
        // The row is locked, so this only fails if the transition table stops allowing it.
        if (!moved.changed) throw new Error(`could not move a Ticket from ${statusBefore} to processing`);
      }

      return { kind: "ingested", ticketId, messageId: inserted.id, newTicket } as const;
    });
  } catch (e) {
    if (e instanceof AlreadyStored) return { kind: "duplicate" };
    throw e;
  }
}
