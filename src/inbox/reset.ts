import { eq } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "../db/db";
import { inbox, localInboxMessages, messages, tickets } from "../db/schema";
import type { InboxReader } from "./adapter";

const laterModuleTables: PgTable[] = [];

/**
 * Adds a later module's table (Runs, Actions) to the Ticket data reset. Registered tables are
 * deleted before Messages and Tickets, the most recently registered first, so a table registered
 * after one it points at is emptied before it. Returns a function that removes the table again.
 */
export function registerTicketDataTable(table: PgTable): () => void {
  laterModuleTables.push(table);
  return () => {
    const i = laterModuleTables.indexOf(table);
    if (i !== -1) laterModuleTables.splice(i, 1);
  };
}

/**
 * Wipes all Ticket data before a demo take, in one transaction: the registered tables, then
 * Messages, Tickets and the local mailbox. The Inbox row and its token stay, so Gmail needs no new
 * consent. Its history point moves to the adapter's current one and its last ingested time to
 * `now`, so the next sync reads only mail that arrives after the reset. Returns how many Tickets
 * and Messages it deleted.
 */
export async function resetTicketData(input: {
  db: Db;
  adapter: Pick<InboxReader, "currentHistoryPoint">;
  now: Date;
}): Promise<{ tickets: number; messages: number }> {
  // Read before the transaction opens, so no adapter call waits on it.
  const historyPoint = await input.adapter.currentHistoryPoint();
  return input.db.transaction(async (tx) => {
    for (const table of [...laterModuleTables].reverse()) await tx.delete(table);
    const deletedMessages = await tx.delete(messages).returning({ id: messages.id });
    const deletedTickets = await tx.delete(tickets).returning({ id: tickets.id });
    await tx.delete(localInboxMessages);
    await tx.update(inbox).set({ historyPoint, lastIngestedInternalDate: input.now }).where(eq(inbox.id, true));
    return { tickets: deletedTickets.length, messages: deletedMessages.length };
  });
}
