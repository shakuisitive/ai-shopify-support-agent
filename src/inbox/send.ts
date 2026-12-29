import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/db";
import { messages, tickets } from "../db/schema";
import { normaliseAddress, type ParsedMessage, type SendInput, type SendResult, type SentReply } from "./adapter";
import { looksLikeUuid } from "./ticket-id";

/**
 * What `send` needs to reply into a Ticket's thread, from its stored data: the latest inbound
 * Message's `From:` address (never `Reply-To`, which ingestion doesn't keep), `In-Reply-To` = its
 * `Message-ID`, `References` = its `References` plus its `Message-ID`, and the Ticket subject with
 * one `Re: `. Null when the Ticket doesn't exist or has no inbound Message.
 */
export async function replyArguments(input: {
  db: Db;
  ticketId: string;
  body: string;
  actionId: string;
}): Promise<SendInput | null> {
  if (!looksLikeUuid(input.ticketId)) return null;
  const [latest] = await input.db
    .select({
      threadId: tickets.gmailThreadId,
      ticketSubject: tickets.subject,
      from: messages.fromAddress,
      rfcMessageId: messages.rfcMessageId,
      references: messages.references,
    })
    .from(messages)
    .innerJoin(tickets, eq(tickets.id, messages.ticketId))
    .where(and(eq(messages.ticketId, input.ticketId), eq(messages.direction, "inbound")))
    .orderBy(desc(messages.internalDate), desc(messages.id))
    .limit(1);
  if (!latest) return null;
  return {
    threadId: latest.threadId,
    to: latest.from,
    subject: replySubject(latest.ticketSubject),
    inReplyTo: latest.rfcMessageId,
    references: [latest.references, latest.rfcMessageId].filter(Boolean).join(" ") || null,
    body: input.body,
    actionId: input.actionId,
  };
}

/** `Re: ` + the subject, unless it already starts with `Re:` in any case. */
function replySubject(subject: string): string {
  return /^\s*re:/i.test(subject) ? subject : `Re: ${subject}`;
}

/**
 * Our sent reply as ingestion takes it, for the executor to store with the Gmail id `send` returned
 * and the time `getSentInternalDate` read. The copy history reports later is then a duplicate.
 */
export function sentReplyMessage(input: {
  send: SendInput;
  sent: SentReply;
  inboxAddress: string;
  internalDate: Date;
}): ParsedMessage {
  return {
    gmailMessageId: input.sent.messageId,
    gmailThreadId: input.sent.threadId,
    labels: ["SENT"],
    from: { address: input.inboxAddress, name: null },
    autoSubmitted: null,
    precedence: null,
    listId: null,
    listUnsubscribe: null,
    recipients: [normaliseAddress(input.send.to)],
    internalDate: input.internalDate,
    rfcMessageId: null,
    references: input.send.references,
    subject: input.send.subject,
    text: input.send.body,
    html: null,
    attachmentCount: 0,
    actionId: input.send.actionId,
  };
}

/** One plain ASCII address: no display name, list, spaces, line breaks or characters that need encoding. */
const PLAIN_ADDRESS = /^[!#-'*+\-/-9=?A-Z^-~]+(?:\.[!#-'*+\-/-9=?A-Z^-~]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/**
 * Why a reply is refused before anything is sent, or null to send it. A recipient that isn't one
 * plain address or an Action id that isn't a uuid is `clear`, so neither can add a recipient or a
 * header, and every reply we send carries an `X-Action-Id` ingestion recognises. An Inbox that
 * isn't connected is `disconnected`. Both adapters check this first.
 */
export async function refusalBeforeSending(
  input: SendInput,
  isConnected: () => Promise<boolean>,
): Promise<Extract<SendResult, { ok: false }> | null> {
  if (!PLAIN_ADDRESS.test(input.to) || !looksLikeUuid(input.actionId)) return { ok: false, kind: "clear" };
  if (!(await isConnected())) return { ok: false, kind: "disconnected" };
  return null;
}

/**
 * The raw RFC 5322 reply: plain text in UTF-8, base64 encoded, with `X-Action-Id`. Line breaks in
 * a stored header value become spaces, so no value can start a header of its own. A non-ASCII
 * subject is sent as RFC 2047 encoded words. `From:` is left for Gmail to set to the account.
 */
export function replyMime(input: SendInput): string {
  const headers: [string, string][] = [
    ["MIME-Version", "1.0"],
    ["To", input.to],
    ["Subject", encodeHeaderText(oneLine(input.subject))],
    ...(input.inReplyTo ? ([["In-Reply-To", oneLine(input.inReplyTo)]] as [string, string][]) : []),
    ...(input.references ? ([["References", oneLine(input.references)]] as [string, string][]) : []),
    ["X-Action-Id", input.actionId],
    ["Content-Type", 'text/plain; charset="UTF-8"'],
    ["Content-Transfer-Encoding", "base64"],
  ];
  const body = Buffer.from(input.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64");
  const lines = body.match(/.{1,76}/g) ?? [];
  return [...headers.map(([name, value]) => `${name}: ${value}`), "", ...lines].join("\r\n");
}

const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

/** Encoded words carry at most 75 characters, so 45 bytes of UTF-8 (60 in base64) each. */
const ENCODED_WORD_BYTES = 45;

/** ASCII text as is; anything else as UTF-8 `B` encoded words, folded one per line. */
function encodeHeaderText(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let chunk = "";
  for (const char of text) {
    if (Buffer.byteLength(chunk + char, "utf8") > ENCODED_WORD_BYTES) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, "utf8").toString("base64")}?=`).join("\r\n ");
}
