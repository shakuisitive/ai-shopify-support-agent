/**
 * Gmail REST API answers for the Gmail adapter's tests, hand-written from the API's documented
 * shapes. Every address is a fake `@demo-store.test` one and every id and token is made up. Bodies
 * are written as text and encoded the way Gmail sends them: base64url bytes in the part's charset.
 */

const b64url = (bytes: Buffer) => bytes.toString("base64url");
const utf8 = (text: string) => b64url(Buffer.from(text, "utf8"));
const latin1 = (text: string) => b64url(Buffer.from(text, "latin1"));

type Header = { name: string; value: string };

const textPart = (partId: string, mimeType: string, charset: string, data: string) => ({
  partId,
  mimeType,
  filename: "",
  headers: [
    { name: "Content-Type", value: `${mimeType}; charset="${charset}"` },
    { name: "Content-Transfer-Encoding", value: "quoted-printable" },
  ],
  body: { size: Buffer.from(data, "base64url").length, data },
});

const topHeaders = (overrides: Header[] = []): Header[] => {
  const base: Header[] = [
    { name: "Delivered-To", value: "support@demo-store.test" },
    { name: "Return-Path", value: "<bounces+carol@mailer.demo-store.test>" },
    { name: "MIME-Version", value: "1.0" },
    { name: "Date", value: "Fri, 25 Dec 2026 10:00:00 +0000" },
    { name: "Message-ID", value: "<CAfake0001@mail.demo-store.test>" },
    { name: "Subject", value: "Where is my order?" },
    { name: "From", value: "Carol Nguyen <carol+orders@demo-store.test>" },
    { name: "Reply-To", value: "someone-else@demo-store.test" },
    { name: "To", value: "support@demo-store.test" },
  ];
  const names = new Set(overrides.map((h) => h.name.toLowerCase()));
  return [...base.filter((h) => !names.has(h.name.toLowerCase())), ...overrides];
};

const message = (input: {
  id: string;
  threadId?: string;
  labelIds?: string[];
  internalDate?: string;
  payload: Record<string, unknown>;
}) => ({
  id: input.id,
  threadId: input.threadId ?? "18f0000000000a01",
  labelIds: input.labelIds ?? ["INBOX", "UNREAD", "CATEGORY_PERSONAL"],
  snippet: "",
  historyId: "500123",
  internalDate: input.internalDate ?? "1798192800000",
  sizeEstimate: 4321,
  payload: input.payload,
});

/** A customer email with a plain-text and an HTML part. */
export const plainAndHtmlMessage = message({
  id: "18f0000000000b01",
  payload: {
    partId: "",
    mimeType: "multipart/alternative",
    filename: "",
    headers: topHeaders([{ name: "Content-Type", value: 'multipart/alternative; boundary="000000000000fakeboundary"' }]),
    body: { size: 0 },
    parts: [
      textPart("0", "text/plain", "UTF-8", utf8("Hi, my order #1001 hasn't arrived. Café order, ☕ thanks!\r\n")),
      textPart("1", "text/html", "UTF-8", utf8("<div dir=\"ltr\">Hi, my order <b>#1001</b> hasn't arrived.</div>")),
    ],
  },
});

/** A single-part HTML email from a sender with no display name, sent in ISO-8859-1. */
export const htmlOnlyLatin1Message = message({
  id: "18f0000000000b02",
  internalDate: "1798196400123",
  payload: {
    partId: "",
    mimeType: "text/html",
    filename: "",
    headers: topHeaders([
      { name: "From", value: "dan@demo-store.test" },
      { name: "Subject", value: "Adresse ändern" },
      { name: "Content-Type", value: 'text/html; charset="ISO-8859-1"' },
    ]),
    body: { size: 40, data: latin1("<p>Bitte die Adresse ändern.</p>") },
  },
});

/** A customer email with a PDF and an inline image, in multipart/mixed around multipart/related. */
export const withAttachmentsMessage = message({
  id: "18f0000000000b03",
  payload: {
    partId: "",
    mimeType: "multipart/mixed",
    filename: "",
    headers: topHeaders([
      { name: "From", value: '"Nguyen, Carol" <Carol@Demo-Store.test>' },
      { name: "Content-Type", value: 'multipart/mixed; boundary="000000000000fakemixed"' },
    ]),
    body: { size: 0 },
    parts: [
      {
        partId: "0",
        mimeType: "multipart/related",
        filename: "",
        headers: [{ name: "Content-Type", value: 'multipart/related; boundary="000000000000fakerelated"' }],
        body: { size: 0 },
        parts: [
          textPart("0.0", "text/plain", "UTF-8", utf8("The box arrived damaged, photo attached.")),
          {
            partId: "0.1",
            mimeType: "image/png",
            filename: "box.png",
            headers: [{ name: "Content-Disposition", value: 'inline; filename="box.png"' }],
            body: { size: 2048, attachmentId: "ANGjdJ_fake_attachment_0001" },
          },
        ],
      },
      {
        partId: "1",
        mimeType: "application/pdf",
        filename: "receipt.pdf",
        headers: [{ name: "Content-Disposition", value: 'attachment; filename="receipt.pdf"' }],
        body: { size: 4096, attachmentId: "ANGjdJ_fake_attachment_0002" },
      },
    ],
  },
});

/** Our own reply coming back through history, sent from the Inbox with its Action id. */
export const ourSendMessage = message({
  id: "18f0000000000b04",
  labelIds: ["SENT"],
  payload: {
    partId: "",
    mimeType: "text/plain",
    filename: "",
    headers: [
      { name: "From", value: "support@demo-store.test" },
      { name: "To", value: "carol+orders@demo-store.test" },
      { name: "Subject", value: "Re: Where is my order?" },
      { name: "Message-ID", value: "<CAfake0002@mail.demo-store.test>" },
      { name: "In-Reply-To", value: "<CAfake0001@mail.demo-store.test>" },
      { name: "References", value: "<CAfake0000@mail.demo-store.test> <CAfake0001@mail.demo-store.test>" },
      { name: "X-Action-Id", value: "0193f000-0000-7000-8000-00000000a001" },
      { name: "Content-Type", value: 'text/plain; charset="UTF-8"' },
    ],
    body: { size: 30, data: utf8("Your order shipped yesterday.") },
  },
});

/** An auto-reply whose display name and subject are RFC 2047 encoded words. */
export const encodedHeadersMessage = message({
  id: "18f0000000000b05",
  payload: {
    partId: "",
    mimeType: "text/plain",
    filename: "",
    headers: topHeaders([
      { name: "From", value: "=?UTF-8?B?Sm9zw6kgR2FyY8OtYQ==?= <jose@demo-store.test>" },
      { name: "Subject", value: "=?ISO-8859-1?Q?Abwesenheitsnotiz:_bin_im_Urlaub?= =?UTF-8?Q?_=E2=98=80?=" },
      { name: "Auto-Submitted", value: "auto-replied" },
      { name: "Precedence", value: "bulk" },
      { name: "Content-Type", value: 'text/plain; charset="UTF-8"' },
    ]),
    body: { size: 20, data: utf8("I'm away until Monday.") },
  },
});

/** A message with a charset Node can't decode, so the bytes are read as UTF-8. */
export const unknownCharsetMessage = message({
  id: "18f0000000000b06",
  payload: {
    partId: "",
    mimeType: "text/plain",
    filename: "",
    headers: topHeaders([{ name: "Content-Type", value: "text/plain; charset=x-made-up-charset" }]),
    body: { size: 5, data: utf8("Hello") },
  },
});

const added = (id: string, threadId: string, labelIds: string[]) => ({ message: { id, threadId, labelIds } });

/** `history.list` page one of two: two customer emails and a draft autosave. */
export const historyPage1 = {
  history: [
    {
      id: "500101",
      messages: [{ id: "18f0000000000c01", threadId: "18f0000000000a01" }],
      messagesAdded: [added("18f0000000000c01", "18f0000000000a01", ["UNREAD", "CATEGORY_PERSONAL", "INBOX"])],
    },
    {
      id: "500102",
      messages: [{ id: "18f0000000000c02", threadId: "18f0000000000a02" }],
      messagesAdded: [added("18f0000000000c02", "18f0000000000a02", ["DRAFT"])],
    },
    {
      id: "500103",
      messages: [{ id: "18f0000000000c03", threadId: "18f0000000000a03" }],
      messagesAdded: [added("18f0000000000c03", "18f0000000000a03", ["INBOX", "UNREAD"])],
    },
  ],
  nextPageToken: "fake-history-page-2",
  historyId: "500110",
};

/** `history.list` page two: an Operator's reply from Gmail, and an entry with no labels. */
export const historyPage2 = {
  history: [
    {
      id: "500105",
      messages: [{ id: "18f0000000000c04", threadId: "18f0000000000a01" }],
      messagesAdded: [added("18f0000000000c04", "18f0000000000a01", ["SENT"])],
    },
    {
      id: "500106",
      messages: [{ id: "18f0000000000c05", threadId: "18f0000000000a04" }],
      messagesAdded: [{ message: { id: "18f0000000000c05", threadId: "18f0000000000a04" } }],
    },
  ],
  historyId: "500110",
};

/** `history.list` when nothing changed: Gmail leaves `history` out. */
export const historyEmpty = { historyId: "500200" };

/** `messages.list` with `in:inbox`, paged. */
export const inboxListPage = (ids: string[], nextPageToken?: string) => ({
  messages: ids.map((id, i) => ({ id, threadId: `18f00000000a${String(i).padStart(4, "0")}` })),
  ...(nextPageToken ? { nextPageToken } : {}),
  resultSizeEstimate: ids.length,
});

/** `messages.list` with no match: Gmail leaves `messages` out. */
export const inboxListEmpty = { resultSizeEstimate: 0 };

export const profile = {
  emailAddress: "Support@Demo-Store.test",
  messagesTotal: 120,
  threadsTotal: 80,
  historyId: "500300",
};

/** Gmail's error body for an unknown message or a history point too old to read after. */
export const notFound = {
  error: {
    code: 404,
    message: "Requested entity was not found.",
    errors: [{ message: "Requested entity was not found.", domain: "global", reason: "notFound" }],
    status: "NOT_FOUND",
  },
};

export const rateLimited = {
  error: {
    code: 429,
    message: "Too many concurrent requests for user.",
    errors: [{ message: "Too many concurrent requests for user.", domain: "global", reason: "rateLimitExceeded" }],
    status: "RESOURCE_EXHAUSTED",
  },
};

/** Gmail reports some per-user usage limits as a 403. */
export const usageLimited = {
  error: {
    code: 403,
    message: "User-rate limit exceeded.",
    errors: [{ message: "User-rate limit exceeded.", domain: "usageLimits", reason: "userRateLimitExceeded" }],
    status: "PERMISSION_DENIED",
  },
};

export const unauthenticated = {
  error: {
    code: 401,
    message: "Request had invalid authentication credentials.",
    errors: [{ message: "Invalid Credentials", domain: "global", reason: "authError", location: "Authorization", locationType: "header" }],
    status: "UNAUTHENTICATED",
  },
};

/** A token granted without the scope a call needs, such as sending. */
export const insufficientScope = {
  error: {
    code: 403,
    message: "Request had insufficient authentication scopes.",
    errors: [{ message: "Insufficient Permission", domain: "global", reason: "insufficientPermissions" }],
    status: "PERMISSION_DENIED",
  },
};

export const badRequest = {
  error: {
    code: 400,
    message: "Invalid query.",
    errors: [{ message: "Invalid query.", domain: "global", reason: "invalidArgument" }],
    status: "INVALID_ARGUMENT",
  },
};

/**
 * A plain-text email as `messages.get` returns it, for tests that need many messages. The sender
 * must be a fake `@demo-store.test` address.
 */
export const plainMessage = (input: {
  id: string;
  threadId: string;
  from: string;
  labelIds?: string[];
  internalDate: Date;
  subject?: string;
  text?: string;
}) =>
  message({
    id: input.id,
    threadId: input.threadId,
    labelIds: input.labelIds ?? ["INBOX", "UNREAD"],
    internalDate: String(input.internalDate.getTime()),
    payload: {
      partId: "",
      mimeType: "text/plain",
      filename: "",
      headers: topHeaders([
        { name: "From", value: input.from },
        { name: "Subject", value: input.subject ?? "Where is my order?" },
        { name: "Message-ID", value: `<${input.id}@mail.demo-store.test>` },
        { name: "Content-Type", value: 'text/plain; charset="UTF-8"' },
      ]),
      body: { size: 0, data: utf8(input.text ?? "Hi, my order hasn't arrived yet.") },
    },
  });

/** A newsletter to several recipients, with list headers, a Cc and two Delivered-To headers. */
export const listMailMessage = message({
  id: "18f0000000000b07",
  payload: {
    partId: "",
    mimeType: "text/plain",
    filename: "",
    headers: topHeaders([
      { name: "From", value: "Deals <deals@news.example.com>" },
      { name: "To", value: '"Owner, Store" <Owner+Store@example.com>, friend@example.com' },
      { name: "Cc", value: "Team <team@example.com>" },
      { name: "Delivered-To", value: "owner+store@example.com" },
      { name: "Delivered-To", value: "OWNER@example.com" },
      { name: "List-Id", value: "Weekly deals <deals.news.example.com>" },
      { name: "List-Unsubscribe", value: "<https://news.example.com/unsubscribe>, <mailto:leave@news.example.com>" },
    ]),
    body: { size: 4, data: Buffer.from("Sale", "utf8").toString("base64url") },
  },
});
