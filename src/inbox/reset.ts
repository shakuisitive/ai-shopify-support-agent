import { eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, auditEntries, inbox, localInboxMessages, messages, modelCalls, runs, tickets } from "../db/schema";
import type { InboxReader } from "./adapter";

/**
 * Wipes all Ticket data before a demo take, in one transaction: audit entries, Actions, then model
 * calls, Messages, Runs, Tickets and the local mailbox. Runs go after Messages, which name the Run
 * that handled them, and before Tickets, which they belong to. The Inbox row and its token stay, so Gmail needs no new
 * consent. Its history point moves to the adapter's current one and its last ingested time to
 * `now`, so the next sync reads only mail that arrives after the reset. With no Inbox recorded there
 * is no point to move, and `adapter` may be null. Returns how many Tickets and Messages it deleted.
 */
export async function resetTicketData(input: {
  db: Db;
  adapter: Pick<InboxReader, "currentHistoryPoint"> | null;
  now: Date;
}): Promise<{ tickets: number; messages: number }> {
  const [recorded] = await input.db.select({ id: inbox.id }).from(inbox);
  if (recorded && !input.adapter) throw new Error("an Inbox is recorded, so resetting needs its adapter to move the point");
  // Read before the transaction opens, so no adapter call waits on it.
  const historyPoint = recorded && input.adapter ? await input.adapter.currentHistoryPoint() : null;
  return input.db.transaction(async (tx) => {
    // Audit entries name Tickets, Runs and Actions, so they go before any of them.
    await tx.delete(auditEntries);
    // Actions name Runs and Tickets, so they go before both.
    await tx.delete(actions);
    await tx.delete(modelCalls);
    const deletedMessages = await tx.delete(messages).returning({ id: messages.id });
    await tx.delete(runs);
    const deletedTickets = await tx.delete(tickets).returning({ id: tickets.id });
    await tx.delete(localInboxMessages);
    if (historyPoint !== null) {
      await tx.update(inbox).set({ historyPoint, lastIngestedInternalDate: input.now }).where(eq(inbox.id, true));
    }
    return { tickets: deletedTickets.length, messages: deletedMessages.length };
  });
}
