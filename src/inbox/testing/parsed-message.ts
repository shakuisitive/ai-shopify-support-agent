import type { ParsedMessage } from "../adapter";

/**
 * A plain customer email as an adapter hands it to ingestion, with only the given fields changed.
 * Its Message-ID follows its Gmail message id unless one is given, so separate emails don't share one.
 */
export function parsedMessage(overrides: Partial<ParsedMessage> = {}): ParsedMessage {
  const gmailMessageId = overrides.gmailMessageId ?? "msg-1";
  return {
    gmailMessageId,
    gmailThreadId: "thread-1",
    labels: ["INBOX"],
    from: { address: "carol@demo-store.test", name: "Carol Nguyen" },
    autoSubmitted: null,
    precedence: null,
    listId: null,
    listUnsubscribe: null,
    recipients: ["support@demo-store.test"],
    internalDate: new Date("2026-12-25T10:00:00Z"),
    rfcMessageId: `<${gmailMessageId}@demo-store.test>`,
    references: null,
    subject: "Refund please",
    text: "I'd like a refund.",
    html: null,
    attachmentCount: 0,
    actionId: null,
    ...overrides,
  };
}
