import { randomUUIDv7 } from "node:crypto";
import { sql } from "drizzle-orm";
import { bigserial, boolean, check, customType, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => Buffer.from(value),
});

/**
 * The staff who sign in to review Actions. Rows are deactivated, never deleted, so every
 * decision an Operator made can always name them.
 */
export const operators = pgTable("operators", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Stored trimmed and lowercased, so uniqueness is case-insensitive. */
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** argon2id, with its parameters encoded in the hash. */
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true }),
});

/**
 * One row per sign-in session: a browser an Operator signed in on. Only the SHA-256 of the
 * cookie's token is kept, so a copy of this table can't be used to sign in.
 */
export const operatorSessions = pgTable(
  "operator_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operators.id),
    tokenHash: bytea("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    absoluteExpiresAt: timestamp("absolute_expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("operator_sessions_operator_id_idx").on(t.operatorId)],
);

/**
 * One row per failed sign-in, counted to slow password guessing. The email is normalised and may
 * belong to no Operator. Successful sign-ins are never stored here.
 */
export const operatorSignInFailures = pgTable(
  "operator_sign_in_failures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    ip: text("ip").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("operator_sign_in_failures_email_ip_at_idx").on(t.email, t.ip, t.at),
    index("operator_sign_in_failures_ip_at_idx").on(t.ip, t.at),
  ],
);

/** The six Ticket statuses. Every change goes through the Inbox and tickets module. */
export const TICKET_STATUSES = [
  "processing",
  "awaiting_approval",
  "needs_operator",
  "executing",
  "answered",
  "closed",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const INBOX_ADAPTERS = ["gmail", "local"] as const;
export type InboxAdapterKind = (typeof INBOX_ADAPTERS)[number];

/** Who made a Ticket's last status change: an Operator, ingestion, or a system actor later modules name. */
export type StatusActor = "operator" | "ingestion" | "routing_rules" | "executor" | "sweep" | "reconcile";

export const MESSAGE_DIRECTIONS = ["inbound", "outbound"] as const;
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number];

const quotedList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * The one store Inbox, as a single row. Records where mail comes from, whether it is connected,
 * and the history point the next sync reads changes after.
 */
export const inbox = pgTable(
  "inbox",
  {
    id: boolean("id").primaryKey().default(true),
    /** Parsed and lowercased. */
    address: text("address").notNull(),
    adapter: text("adapter").$type<InboxAdapterKind>().notNull(),
    state: text("state").$type<"connected" | "disconnected">().notNull(),
    /** Null for the local adapter, which needs no token. */
    refreshTokenEncrypted: bytea("refresh_token_encrypted"),
    historyPoint: text("history_point").notNull(),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    connectedByOperatorId: uuid("connected_by_operator_id").references(() => operators.id),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastIngestedInternalDate: timestamp("last_ingested_internal_date", { withTimezone: true }),
  },
  (t) => [
    check("inbox_single_row", sql`${t.id}`),
    check("inbox_adapter", sql`${t.adapter} in (${quotedList(INBOX_ADAPTERS)})`),
    check("inbox_state", sql`${t.state} in ('connected', 'disconnected')`),
  ],
);

/** One customer conversation: one Gmail thread. */
export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().$defaultFn(() => randomUUIDv7()),
    gmailThreadId: text("gmail_thread_id").notNull().unique(),
    /** From the first Message. */
    subject: text("subject").notNull(),
    /** Parsed from `From:`, trimmed and lowercased, `+tags` kept. */
    customerEmail: text("customer_email").notNull(),
    customerName: text("customer_name"),
    /** The first Message's `internalDate`. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    status: text("status").$type<TicketStatus>().notNull(),
    /** Required for `needs_operator`, null otherwise. */
    statusReasonCode: text("status_reason_code"),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }).notNull(),
    /** `operator`, `ingestion`, or the system actor that made the last change. */
    statusChangedBy: text("status_changed_by").$type<StatusActor>().notNull(),
    /** Null for system changes. */
    statusChangedByOperatorId: uuid("status_changed_by_operator_id").references(() => operators.id),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
    /** The oldest inbound Message not followed by an outbound one; null when no customer is waiting. */
    waitingSince: timestamp("waiting_since", { withTimezone: true }),
  },
  (t) => [
    check("tickets_status", sql`${t.status} in (${quotedList(TICKET_STATUSES)})`),
    check(
      "tickets_reason_code_only_for_needs_operator",
      sql`(${t.status} = 'needs_operator') = (${t.statusReasonCode} is not null)`,
    ),
  ],
);

/** One email in a Ticket: one Gmail message id. */
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().$defaultFn(() => randomUUIDv7()),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    gmailMessageId: text("gmail_message_id").notNull().unique(),
    direction: text("direction").$type<MessageDirection>().notNull(),
    fromAddress: text("from_address").notNull(),
    fromName: text("from_name"),
    /** Gmail's `internalDate`, the time of record, never the poller's clock. */
    internalDate: timestamp("internal_date", { withTimezone: true }).notNull(),
    rfcMessageId: text("rfc_message_id"),
    references: text("references"),
    subject: text("subject").notNull(),
    fullText: text("full_text").notNull(),
    /** The text with quoted history removed, capped. */
    newContent: text("new_content").notNull(),
    bodyTruncated: boolean("body_truncated").notNull().default(false),
    attachmentCount: integer("attachment_count").notNull().default(0),
    /** Set for our own sends. */
    actionId: uuid("action_id"),
    /** Inbound only. Null means no Run has handled the Message yet. */
    processedAt: timestamp("processed_at", { withTimezone: true }),
    processedByRunId: uuid("processed_by_run_id"),
  },
  (t) => [
    check("messages_direction", sql`${t.direction} in (${quotedList(MESSAGE_DIRECTIONS)})`),
    index("messages_ticket_id_internal_date_idx").on(t.ticketId, t.internalDate),
    index("messages_unprocessed_inbound_idx")
      .on(t.ticketId)
      .where(sql`${t.direction} = 'inbound' and ${t.processedAt} is null`),
  ],
);

/**
 * The local Inbox adapter's mailbox, for development and tests only: fake inbound mail queued by
 * the Simulate form or fixtures, and replies recorded instead of sent. `seq` is its history point.
 */
export const localInboxMessages = pgTable(
  "local_inbox_messages",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    gmailMessageId: text("gmail_message_id").notNull().unique(),
    gmailThreadId: text("gmail_thread_id").notNull(),
    labels: text("labels").array().notNull(),
    /** The raw `From:` header, `Name <address>` or a bare address, parsed when read like Gmail's. */
    fromHeader: text("from_header").notNull(),
    toAddress: text("to_address").notNull(),
    subject: text("subject").notNull(),
    textBody: text("text_body"),
    htmlBody: text("html_body"),
    internalDate: timestamp("internal_date", { withTimezone: true }).notNull(),
    rfcMessageId: text("rfc_message_id"),
    inReplyTo: text("in_reply_to"),
    references: text("references"),
    autoSubmitted: text("auto_submitted"),
    precedence: text("precedence"),
    attachmentCount: integer("attachment_count").notNull().default(0),
    actionId: text("action_id"),
  },
  (t) => [index("local_inbox_messages_gmail_thread_id_idx").on(t.gmailThreadId)],
);

/**
 * One row per Connect Gmail click. Only the SHA-256 of the random `state` sent to Google is kept,
 * bound to the sign-in session that clicked, so the callback can check it is single use, recent
 * and returning to the same browser.
 */
export const gmailOauthStates = pgTable(
  "gmail_oauth_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stateHash: bytea("state_hash").notNull().unique(),
    signInSessionId: uuid("sign_in_session_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [index("gmail_oauth_states_created_at_idx").on(t.createdAt)],
);
