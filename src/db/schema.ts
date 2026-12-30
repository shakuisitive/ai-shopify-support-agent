import { randomUUIDv7 } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { OUTCOMES, ROUTES, type Route } from "../agent/result";
import { ACTION_KINDS, type ActionKind } from "../store/actions";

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

/** Reason codes that belong to the Ticket rather than to a Run. */
export const TICKET_REASON_CODES = ["rejected", "action_failed", "order_changed", "reopened"] as const;
export type TicketReasonCode = (typeof TICKET_REASON_CODES)[number];

/** Who changes a Ticket's status or an Action's state: an Operator, named by id, or a part of the system. */
export const ACTORS = ["operator", "ingestion", "routing_rules", "executor", "sweep", "reconcile"] as const;
export type StatusActor = (typeof ACTORS)[number];
/** A part of the system acting on its own: every actor but an Operator. */
export type SystemActor = Exclude<StatusActor, "operator">;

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
    // The reports pick the Tickets that arrived in a range.
    index("tickets_created_at_idx").on(t.createdAt),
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
    processedByRunId: uuid("processed_by_run_id").references((): AnyPgColumn => runs.id),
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
    listId: text("list_id"),
    listUnsubscribe: text("list_unsubscribe"),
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

/**
 * How a Run ended: the agent's own outcomes, plus `error` for a Run whose agent call threw. An
 * `error` Run has no Route and may have no model calls, since calls made before the throw are lost.
 */
export const RUN_OUTCOMES = [...OUTCOMES, "error"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** Outcomes whose order was read and checked: the only Runs that may keep a Snapshot. */
export const SNAPSHOT_OUTCOMES = ["completed", "draft_failed"] as const satisfies readonly RunOutcome[];

export const MODEL_CALL_ROLES = ["classify", "classify_retry", "draft_step"] as const;
export type ModelCallRole = (typeof MODEL_CALL_ROLES)[number];

/**
 * One pass of the agent over a Ticket, written once when it finishes and never updated. Its cost is
 * the sum of its model calls, fixed at write time.
 */
export const runs = pgTable(
  "runs",
  {
    /** UUIDv7, chosen by the caller so it can be used in the same transaction before the row exists. */
    id: uuid("id").primaryKey(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    /** 1 for a first try. */
    attempt: integer("attempt").notNull(),
    /** The Run this one re-ran after its Snapshot went stale. */
    rerunOfRunId: uuid("rerun_of_run_id").references((): AnyPgColumn => runs.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
    outcome: text("outcome").$type<RunOutcome>().notNull(),
    retryable: boolean("retryable").notNull(),
    intents: text("intents").array().notNull(),
    confidence: real("confidence"),
    extracted: jsonb("extracted"),
    flags: text("flags").array().notNull(),
    /** Null only for an `error` Run, which never reached routing. */
    route: text("route").$type<Route>(),
    /** In the order routing produced them. `history_truncated` among them marks a capped thread. */
    reasonCodes: text("reason_codes").array().notNull(),
    snapshot: jsonb("snapshot"),
    reply: text("reply"),
    rationale: text("rationale"),
    citedSectionIds: text("cited_section_ids").array().notNull(),
    /** The Draft's tool calls in call order, each with its input and what it returned. */
    toolCalls: jsonb("tool_calls").notNull(),
    /** Whole micro-dollars: the sum of the Run's model calls. */
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    traceId: text("trace_id"),
    traceUrl: text("trace_url"),
  },
  (t) => [
    check("runs_outcome", sql`${t.outcome} in (${quotedList(RUN_OUTCOMES)})`),
    check("runs_route", sql`${t.route} in (${quotedList(ROUTES)})`),
    check("runs_route_unless_error", sql`(${t.outcome} = 'error') = (${t.route} is null)`),
    check(
      "runs_snapshot_only_when_order_checked",
      sql`${t.snapshot} is null or ${t.outcome} in (${quotedList(SNAPSHOT_OUTCOMES)})`,
    ),
    check("runs_attempt_positive", sql`${t.attempt} >= 1`),
    check("runs_cost_not_negative", sql`${t.costMicros} >= 0`),
    check("runs_trace_url_needs_trace_id", sql`${t.traceUrl} is null or ${t.traceId} is not null`),
    index("runs_ticket_id_started_at_idx").on(t.ticketId, t.startedAt),
  ],
);

/**
 * One model call inside a Run, priced once at write time and never updated. A call that reported no
 * usage is kept with zero tokens and zero cost, flagged `usage_missing`.
 */
export const modelCalls = pgTable(
  "model_calls",
  {
    id: uuid("id").primaryKey().$defaultFn(() => randomUUIDv7()),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id),
    /** The call's place within its Run, from 1. */
    seq: integer("seq").notNull(),
    role: text("role").$type<ModelCallRole>().notNull(),
    attempt: integer("attempt").notNull(),
    /** The call's place within its Draft attempt, from 1. Null for Classify. */
    step: integer("step"),
    modelId: text("model_id").notNull(),
    inputUncached: integer("input_uncached").notNull(),
    inputCacheRead: integer("input_cache_read").notNull(),
    inputCacheWrite: integer("input_cache_write").notNull(),
    outputText: integer("output_text").notNull(),
    outputReasoning: integer("output_reasoning").notNull(),
    usageMissing: boolean("usage_missing").notNull(),
    /** Whole micro-dollars, rounded once for the call. */
    costMicros: integer("cost_micros").notNull(),
    priceTableVersion: text("price_table_version").notNull(),
    /** The usage object exactly as the call reported it. Null when it reported none. */
    rawUsage: jsonb("raw_usage"),
    /** How long the call took. Null when it reported nothing to time. */
    latencyMs: integer("latency_ms"),
    /** The Run's start instant: spend is counted by when its Run began. */
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("model_calls_role", sql`${t.role} in (${quotedList(MODEL_CALL_ROLES)})`),
    check("model_calls_step_only_for_draft", sql`(${t.role} = 'draft_step') = (${t.step} is not null)`),
    check(
      "model_calls_usage_missing_is_free",
      sql`not ${t.usageMissing} or (${t.inputUncached} = 0 and ${t.inputCacheRead} = 0 and ${t.inputCacheWrite} = 0 and ${t.outputText} = 0 and ${t.outputReasoning} = 0 and ${t.costMicros} = 0)`,
    ),
    check("model_calls_cost_not_negative", sql`${t.costMicros} >= 0`),
    unique("model_calls_run_id_seq_unique").on(t.runId, t.seq),
  ],
);

/**
 * The nine Action states. All are terminal except `unknown`, which an Operator resolves to
 * `succeeded` or `failed`. A new Action starts `awaiting_approval`, or `approved` when the routing
 * rules approved it.
 */
export const ACTION_STATES = [
  "awaiting_approval",
  "approved",
  "executing",
  "succeeded",
  "failed",
  "unknown",
  "rejected",
  "superseded",
  "stale",
] as const;
export type ActionState = (typeof ACTION_STATES)[number];

/**
 * Why a waiting Action was withdrawn without running: a new customer Message, an Operator reply
 * from Gmail, the order changing or the refund window closing before execution, the Ticket
 * leaving `processing` while its Run was in progress, or (for a reply) its Run's change failing or
 * ending unclear, so nothing reaches the customer about a change that didn't happen or may not have.
 */
export const WITHDRAWAL_REASONS = [
  "new_message",
  "operator_reply",
  "order_changed",
  "refund_window_closed",
  "ticket_left_processing",
  "change_did_not_succeed",
] as const;
export type WithdrawalReason = (typeof WITHDRAWAL_REASONS)[number];

/** Why an Action failed, when the app names the reason itself rather than passing on Shopify's or Gmail's message. */
export const ACTION_FAILURE_REASONS = ["store_unavailable", "inbox_disconnected"] as const;
export type ActionFailureReason = (typeof ACTION_FAILURE_REASONS)[number];

/** The states of an Action withdrawn without ever running. */
export const WITHDRAWN_STATES = ["superseded", "stale"] as const satisfies readonly ActionState[];

/** States an Action can only reach through its claim, so it has a claim time. */
const CLAIMED_STATES = ["executing", "succeeded", "unknown"] as const satisfies readonly ActionState[];

/**
 * One change to the outside world proposed by a Run: a reply or an order change. Its state only
 * moves through a conditional update paired with an `action_state` audit entry, so it runs at most
 * once.
 */
export const actions = pgTable(
  "actions",
  {
    /** UUIDv7, the same id as the payload's `actionId`: the refund's idempotency key and the reply's `X-Action-Id`. */
    id: uuid("id").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    kind: text("kind").$type<ActionKind>().notNull(),
    /** Execution order within the Run, from 1: a change before its reply. */
    seq: integer("seq").notNull(),
    /** The exact text `serialisePayload` gave. Never jsonb, which would reorder its keys; sent unchanged. */
    payload: text("payload").notNull(),
    state: text("state").$type<ActionState>().notNull(),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }).notNull(),
    /** When the executor claimed it; the sweep's clock. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /** The reply the Operator approved instead of the draft, which stays in the payload. */
    editedText: text("edited_text"),
    editedByOperatorId: uuid("edited_by_operator_id").references(() => operators.id),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** For a retried reply: the failed Action it retries. */
    retryOfActionId: uuid("retry_of_action_id").references((): AnyPgColumn => actions.id),
    /** The Gmail message id, Shopify refund id or cancel job id. */
    outsideRef: text("outside_ref"),
    failureReasonCode: text("failure_reason_code").$type<ActionFailureReason>(),
    /** What Shopify or Gmail said, shown to the Operator and never logged. */
    failureText: text("failure_text"),
    /** Reconcile's last check: when, what it read, and whether it confirmed the Action happened. */
    reconcileResult: jsonb("reconcile_result"),
    withdrawnBecause: text("withdrawn_because").$type<WithdrawalReason>(),
    /** The Snapshot fields that differed when the Action went stale. */
    changedFields: text("changed_fields").array(),
    /** The first time its reply was deferred while the Inbox was disconnected. */
    deferredSince: timestamp("deferred_since", { withTimezone: true }),
  },
  (t) => [
    check("actions_kind", sql`${t.kind} in (${quotedList(ACTION_KINDS)})`),
    check("actions_state", sql`${t.state} in (${quotedList(ACTION_STATES)})`),
    check("actions_seq_positive", sql`${t.seq} >= 1`),
    check(
      "actions_payload_matches_row",
      sql`(${t.payload}::jsonb ->> 'actionId') = ${t.id}::text and (${t.payload}::jsonb ->> 'kind') = ${t.kind} and (${t.payload}::jsonb ->> 'ticketId') = ${t.ticketId}::text`,
    ),
    check("actions_claimed_when_claimed_state", sql`${t.state} not in (${quotedList(CLAIMED_STATES)}) or ${t.claimedAt} is not null`),
    check(
      "actions_edit_complete",
      sql`(${t.editedText} is null) = (${t.editedByOperatorId} is null) and (${t.editedText} is null) = (${t.editedAt} is null)`,
    ),
    check("actions_edit_only_for_reply", sql`${t.editedText} is null or ${t.kind} = 'send_reply'`),
    check("actions_retry_only_for_reply", sql`${t.retryOfActionId} is null or ${t.kind} = 'send_reply'`),
    check(
      "actions_failure_reason_code",
      sql`${t.failureReasonCode} is null or (${t.failureReasonCode} in (${quotedList(ACTION_FAILURE_REASONS)}) and ${t.state} = 'failed')`,
    ),
    check(
      "actions_withdrawn_because",
      sql`${t.withdrawnBecause} is null or (${t.withdrawnBecause} in (${quotedList(WITHDRAWAL_REASONS)}) and ${t.state} in (${quotedList(WITHDRAWN_STATES)}))`,
    ),
    check("actions_changed_fields_only_when_stale", sql`${t.changedFields} is null or ${t.state} = 'stale'`),
    // Its index also serves lookups by Run alone.
    unique("actions_run_id_seq_unique").on(t.runId, t.seq),
    index("actions_ticket_id_state_idx").on(t.ticketId, t.state),
  ],
);

/**
 * What an audit entry records: an Action's state change, a Ticket's status change, an Operator's
 * edit to a reply, or a failed send retried as a new Action.
 */
export const AUDIT_ENTRY_KINDS = ["action_state", "ticket_status", "reply_edited", "send_retried"] as const;
export type AuditEntryKind = (typeof AUDIT_ENTRY_KINDS)[number];

/**
 * One fact in a Ticket's trail, appended in the same transaction as the change it records and never
 * updated or deleted. The id is a UUIDv7, so ids sort by time.
 */
export const auditEntries = pgTable(
  "audit_entries",
  {
    id: uuid("id").primaryKey().$defaultFn(() => randomUUIDv7()),
    at: timestamp("at", { withTimezone: true }).notNull(),
    kind: text("kind").$type<AuditEntryKind>().notNull(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    runId: uuid("run_id").references(() => runs.id),
    actionId: uuid("action_id").references(() => actions.id),
    /** For `send_retried`: the failed Action the new one retries. */
    relatedActionId: uuid("related_action_id").references(() => actions.id),
    actor: text("actor").$type<StatusActor>().notNull(),
    /** Set exactly when the actor is `operator`. */
    operatorId: uuid("operator_id").references(() => operators.id),
    /** Null when the entry records a creation. */
    fromState: text("from_state"),
    /** An Action state, or a Ticket status for `ticket_status` entries. */
    toState: text("to_state").notNull(),
    /** A Run-level or Ticket-level Reason code. */
    reasonCode: text("reason_code"),
    note: text("note"),
    /** What an outside call returned, or reconcile's evidence; its shape depends on the kind. */
    detail: jsonb("detail"),
    traceId: text("trace_id"),
  },
  (t) => [
    check("audit_entries_kind", sql`${t.kind} in (${quotedList(AUDIT_ENTRY_KINDS)})`),
    check("audit_entries_actor", sql`${t.actor} in (${quotedList(ACTORS)})`),
    check("audit_entries_operator_id_only_for_operator", sql`(${t.actor} = 'operator') = (${t.operatorId} is not null)`),
    check(
      "audit_entries_states",
      sql`case when ${t.kind} = 'ticket_status'
        then ${t.toState} in (${quotedList(TICKET_STATUSES)}) and (${t.fromState} is null or ${t.fromState} in (${quotedList(TICKET_STATUSES)}))
        else ${t.toState} in (${quotedList(ACTION_STATES)}) and (${t.fromState} is null or ${t.fromState} in (${quotedList(ACTION_STATES)}))
      end`,
    ),
    index("audit_entries_ticket_id_at_idx").on(t.ticketId, t.at),
    index("audit_entries_run_id_idx").on(t.runId),
    index("audit_entries_action_id_idx").on(t.actionId),
  ],
);
