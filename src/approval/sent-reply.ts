import type { Db } from "../db/db";
import { inbox as inboxes } from "../db/schema";
import type { InboxAdapter, SendInput, SentReply } from "../inbox/adapter";
import { ingestMessage } from "../inbox/ingest";
import { sentReplyMessage } from "../inbox/send";
import type { Action } from "./actions";
import { payloadVariables } from "./plan-steps";
import { supersedeWaitingActions } from "./supersede";

/** The reply's text as it goes out: the Operator's edit when there is one, else the draft. */
export function replyText(reply: Action): string {
  return reply.editedText ?? payloadVariables<{ text: string }>(reply.payload).text;
}

/**
 * Stores a reply that is in Gmail as an outbound Message with Gmail's `internalDate`. If that read
 * fails nothing is stored: the poller stores Gmail's copy, which carries the Action id, with Gmail's
 * time. A copy already stored (by the poller, or an earlier call) is not stored again.
 */
export async function storeSentReply(input: {
  db: Db;
  inbox: Pick<InboxAdapter, "getSentInternalDate">;
  send: SendInput;
  sent: SentReply;
  bodyMaxChars: number;
  now: Date;
}): Promise<void> {
  const { db, send, sent } = input;
  const internalDate = await input.inbox.getSentInternalDate(sent.messageId).catch(() => null);
  const [recorded] = await db.select({ address: inboxes.address }).from(inboxes);
  if (!internalDate || !recorded) return;
  await ingestMessage({
    db,
    message: sentReplyMessage({ send, sent, inboxAddress: recorded.address, internalDate }),
    inbox: { address: recorded.address },
    bodyMaxChars: input.bodyMaxChars,
    now: input.now,
    // The stored reply carries its Action id, so it never withdraws a plan; wired as every ingestion is.
    onActivity: supersedeWaitingActions,
  });
}
