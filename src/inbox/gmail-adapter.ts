import { z } from "zod";
import {
  InboxAdapterError,
  normaliseAddress,
  type InboxAdapter,
  type InboxChange,
  type ParsedMessage,
  type SendResult,
} from "./adapter";
import { parseAddressHeader, parseAddressList } from "./address-header";
import type { GmailAccessTokens } from "./gmail-access-token";
import { decodeCharset, decodeEncodedWords } from "./mime-text";
import { refusalBeforeSending, replyMime } from "./send";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const REQUEST_TIMEOUT_MS = 30_000;
/** Gmail refuses a token granted without the scope a call needs as a 403 with this reason. */
const MISSING_SCOPE_REASON = "insufficientPermissions";
/** Gmail reports some per-user usage limits as a 403 with one of these reasons. */
const USAGE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

const labels = z.array(z.string()).optional();
/** Gmail documents history ids as strings but may send numbers; the module keeps them as text. */
const historyId = z.union([z.string(), z.number()]).transform(String);

/** The `pageToken` query parameter, when there is a next page to read. */
const pageParam = (pageToken: string | undefined): [string, string][] => (pageToken ? [["pageToken", pageToken]] : []);

const historySchema = z.object({
  history: z
    .array(
      z.object({
        messagesAdded: z
          .array(z.object({ message: z.object({ id: z.string(), threadId: z.string(), labelIds: labels }) }))
          .optional(),
      }),
    )
    .optional(),
  nextPageToken: z.string().optional(),
  historyId,
});

const messageListSchema = z.object({
  messages: z.array(z.object({ id: z.string(), threadId: z.string() })).optional(),
  nextPageToken: z.string().optional(),
});

const profileSchema = z.object({
  emailAddress: z.string(),
  historyId,
});

interface GmailPart {
  mimeType?: string | undefined;
  filename?: string | undefined;
  headers?: { name: string; value: string }[] | undefined;
  body?: { data?: string | undefined; attachmentId?: string | undefined } | undefined;
  parts?: GmailPart[] | undefined;
}

const partSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    body: z.object({ data: z.string().optional(), attachmentId: z.string().optional() }).optional(),
    parts: z.array(partSchema).optional(),
  }),
);

const messageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: labels,
  internalDate: z.string().regex(/^\d+$/),
  payload: partSchema,
});

/** `messages.get` with `format=minimal`: no headers or body. */
const minimalMessageSchema = z.object({ internalDate: z.string().regex(/^\d+$/) });

/** `threads.get` with `format=metadata`, asking for `X-Action-Id` only. */
const threadSchema = z.object({
  messages: z
    .array(
      z.object({
        id: z.string(),
        payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).optional(),
      }),
    )
    .optional(),
});

const sentSchema = z.object({ id: z.string().min(1), threadId: z.string().min(1) });

const NOT_FOUND = Symbol("not found");
const CLEAR: SendResult = { ok: false, kind: "clear" };
const UNCLEAR: SendResult = { ok: false, kind: "unclear" };
const DISCONNECTED: SendResult = { ok: false, kind: "disconnected" };

/** Whether the store Inbox is connected, and marking it disconnected once Google refuses the grant. */
export interface InboxConnection {
  isConnected(): Promise<boolean>;
  markDisconnected(): Promise<void>;
}

/**
 * The store Inbox over the Gmail REST API, through an injected `fetch` and access-token provider.
 * Reads fail with an {@link InboxAdapterError}: `disconnected` when the grant is gone, `transient`
 * for network errors, timeouts, 5xx and rate limits, `unexpected` otherwise. A 404 is an answer, not
 * a failure: an expired history point or a message that no longer exists.
 *
 * `send` never throws for Gmail's answers. Google 4xx other than auth is `clear`, and so is a token
 * refresh that fails for any other reason than a refused grant, since nothing was sent. A 401 is
 * retried once with a fresh token; a second 401, a grant without the send scope or a refused grant
 * is `disconnected`, and the Inbox is marked so. Timeouts, connection errors, 5xx and a sent answer
 * without a message id are `unclear`.
 */
export function gmailInboxAdapter(input: {
  fetch: typeof fetch;
  tokens: GmailAccessTokens;
  /** `INBOX_RESYNC_MAX_PAGES`: the most `messages.list` pages one resync reads. */
  resyncMaxPages: number;
  connection: InboxConnection;
}): InboxAdapter {
  async function get<T>(path: string, params: [string, string][], schema: z.ZodType<T>): Promise<T | typeof NOT_FOUND> {
    const token = await input.tokens.get();
    if (!token.ok) throw new InboxAdapterError(token.kind);
    const url = `${API}${path}${params.length > 0 ? `?${new URLSearchParams(params).toString()}` : ""}`;
    let response: Response;
    try {
      response = await input.fetch(url, {
        headers: { authorization: `Bearer ${token.accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new InboxAdapterError("transient");
    }
    if (response.status === 404) return NOT_FOUND;
    if (response.status === 401) {
      // Refused before its expiry: the next call refreshes, and a revoked grant then shows as invalid_grant.
      input.tokens.drop();
      throw new InboxAdapterError("transient");
    }
    if (response.status === 429 || response.status >= 500) throw new InboxAdapterError("transient");
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 403 && isUsageLimit(body)) throw new InboxAdapterError("transient");
    if (!response.ok) throw new InboxAdapterError("unexpected");
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new InboxAdapterError("unexpected");
    return parsed.data;
  }

  /** A call whose target always exists, so a 404 is a failure. */
  async function getFound<T>(path: string, params: [string, string][], schema: z.ZodType<T>): Promise<T> {
    const result = await get(path, params, schema);
    if (result === NOT_FOUND) throw new InboxAdapterError("unexpected");
    return result;
  }

  return {
    kind: "gmail",

    async listChangesSince(historyPoint) {
      const changes: InboxChange[] = [];
      const seen = new Set<string>();
      let pageToken: string | undefined;
      let latest: string;
      do {
        const page = await get(
          "/history",
          [
            ["startHistoryId", historyPoint],
            ["historyTypes", "messageAdded"],
            ...pageParam(pageToken),
          ],
          historySchema,
        );
        if (page === NOT_FOUND) return { kind: "history_expired" };
        for (const entry of page.history ?? []) {
          for (const { message } of entry.messagesAdded ?? []) {
            const messageLabels = message.labelIds ?? [];
            // A draft autosave is never mail to ingest, and fetching it may 404 a moment later.
            if (messageLabels.includes("DRAFT") || seen.has(message.id)) continue;
            seen.add(message.id);
            changes.push({ messageId: message.id, threadId: message.threadId, labels: messageLabels });
          }
        }
        latest = page.historyId;
        pageToken = page.nextPageToken;
      } while (pageToken);
      return { kind: "changes", changes, historyPoint: latest };
    },

    async listRecentInbox(since) {
      const changes: InboxChange[] = [];
      const seen = new Set<string>();
      let pageToken: string | undefined;
      const query = `in:inbox after:${Math.floor(since.getTime() / 1000)}`;
      let capped = false;
      for (let page = 0; page < input.resyncMaxPages; page++) {
        const list = await getFound(
          "/messages",
          [["q", query], ...pageParam(pageToken)],
          messageListSchema,
        );
        for (const { id, threadId } of list.messages ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          // `messages.list` carries no labels; the query matched Inbox mail, and the fetch reads the full set.
          changes.push({ messageId: id, threadId, labels: ["INBOX"] });
        }
        pageToken = list.nextPageToken;
        if (!pageToken) break;
        // Gmail lists newest first, so stopping here leaves the oldest mail unread.
        capped = page === input.resyncMaxPages - 1;
      }
      return { changes, capped };
    },

    async getMessage(messageId) {
      const message = await get(`/messages/${encodeURIComponent(messageId)}`, [["format", "full"]], messageSchema);
      if (message === NOT_FOUND) return { gone: true };
      return parseGmailMessage(message);
    },

    async currentHistoryPoint() {
      return (await getFound("/profile", [], profileSchema)).historyId;
    },

    async profileAddress() {
      return normaliseAddress((await getFound("/profile", [], profileSchema)).emailAddress);
    },

    async send(reply) {
      const refusal = await refusalBeforeSending(reply, input.connection.isConnected);
      if (refusal) return refusal;
      const body = JSON.stringify({ raw: Buffer.from(replyMime(reply), "utf8").toString("base64url"), threadId: reply.threadId });
      // A 401 means Gmail took nothing, so one retry with a fresh token can't send twice.
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = await input.tokens.get();
        if (!token.ok) {
          if (token.kind !== "disconnected") return CLEAR;
          await input.connection.markDisconnected();
          return DISCONNECTED;
        }
        let response: Response;
        try {
          response = await input.fetch(`${API}/messages/send`, {
            method: "POST",
            headers: { authorization: `Bearer ${token.accessToken}`, "content-type": "application/json" },
            body,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
        } catch {
          return UNCLEAR;
        }
        if (response.status === 401) {
          input.tokens.drop();
          continue;
        }
        if (response.status >= 400 && response.status < 500) {
          if (response.status !== 403 || !hasReason(await response.json().catch(() => undefined), MISSING_SCOPE_REASON)) return CLEAR;
          await input.connection.markDisconnected();
          return DISCONNECTED;
        }
        if (!response.ok) return UNCLEAR;
        const sent = sentSchema.safeParse(await response.json().catch(() => undefined));
        if (!sent.success) return UNCLEAR;
        return { ok: true, messageId: sent.data.id, threadId: sent.data.threadId };
      }
      await input.connection.markDisconnected();
      return DISCONNECTED;
    },

    async getSentInternalDate(messageId) {
      const message = await get(`/messages/${encodeURIComponent(messageId)}`, [["format", "minimal"]], minimalMessageSchema);
      return message === NOT_FOUND ? null : new Date(Number(message.internalDate));
    },

    async listThreadActionIds(threadId) {
      const thread = await get(
        `/threads/${encodeURIComponent(threadId)}`,
        [
          ["format", "metadata"],
          ["metadataHeaders", "X-Action-Id"],
        ],
        threadSchema,
      );
      if (thread === NOT_FOUND) return [];
      return (thread.messages ?? []).map((message) => ({
        messageId: message.id,
        actionId: message.payload ? header(message.payload, "X-Action-Id") : null,
      }));
    },
  };
}

const errorReasons = z.object({ error: z.object({ errors: z.array(z.object({ reason: z.string() })) }) });

function isUsageLimit(body: unknown): boolean {
  const reasons = errorReasons.safeParse(body);
  return reasons.success && reasons.data.error.errors.some((e) => USAGE_LIMIT_REASONS.has(e.reason));
}

function hasReason(body: unknown, reason: string): boolean {
  const reasons = errorReasons.safeParse(body);
  return reasons.success && reasons.data.error.errors.some((e) => e.reason === reason);
}

function header(part: GmailPart, name: string): string | null {
  const wanted = name.toLowerCase();
  return part.headers?.find((h) => h.name.toLowerCase() === wanted)?.value ?? null;
}

/** Every value of the named header, in header order; a message can carry `Delivered-To` more than once. */
function headerValues(part: GmailPart, name: string): string[] {
  const wanted = name.toLowerCase();
  return (part.headers ?? []).filter((h) => h.name.toLowerCase() === wanted).map((h) => h.value);
}

const RECIPIENT_HEADERS = ["To", "Cc", "Delivered-To"] as const;

function charsetOf(part: GmailPart): string | null {
  const contentType = header(part, "Content-Type");
  const match = contentType ? /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType) : null;
  return match ? match[1]! : null;
}

/** Turns Gmail's `format=full` message into the shape ingestion takes. */
function parseGmailMessage(message: z.infer<typeof messageSchema>): ParsedMessage {
  const { payload } = message;
  let text: string | null = null;
  let html: string | null = null;
  let attachmentCount = 0;

  const visit = (part: GmailPart) => {
    // Counted, never fetched; a forwarded email attached as a file counts once.
    if ((part.filename ?? "") !== "" || part.body?.attachmentId) {
      attachmentCount++;
      return;
    }
    if (part.parts) {
      part.parts.forEach(visit);
      return;
    }
    const data = part.body?.data;
    if (data === undefined) return;
    const mimeType = (part.mimeType ?? "").toLowerCase();
    if (mimeType === "text/plain" && text === null) text = decodeCharset(Buffer.from(data, "base64url"), charsetOf(part));
    if (mimeType === "text/html" && html === null) html = decodeCharset(Buffer.from(data, "base64url"), charsetOf(part));
  };
  visit(payload);

  const from = header(payload, "From");
  return {
    gmailMessageId: message.id,
    gmailThreadId: message.threadId,
    labels: message.labelIds ?? [],
    from: from === null ? null : parseAddressHeader(from),
    autoSubmitted: header(payload, "Auto-Submitted"),
    precedence: header(payload, "Precedence"),
    listId: header(payload, "List-Id"),
    listUnsubscribe: header(payload, "List-Unsubscribe"),
    // In header-name order (To, then Cc, then Delivered-To), not the order the headers appear.
    recipients: parseAddressList(RECIPIENT_HEADERS.flatMap((name) => headerValues(payload, name))),
    internalDate: new Date(Number(message.internalDate)),
    rfcMessageId: header(payload, "Message-ID"),
    references: header(payload, "References"),
    subject: decodeEncodedWords(header(payload, "Subject") ?? ""),
    text,
    html,
    attachmentCount,
    actionId: header(payload, "X-Action-Id"),
  };
}
