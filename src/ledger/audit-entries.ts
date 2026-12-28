import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { REASON_CODES, type ReasonCode } from "../agent/result";
import type { Db } from "../db/db";
import {
  ACTION_STATES,
  ACTORS,
  AUDIT_ENTRY_KINDS,
  auditEntries,
  operators,
  TICKET_REASON_CODES,
  TICKET_STATUSES,
  type ActionState,
  type AuditEntryKind,
  type StatusActor,
  type SystemActor,
  type TicketReasonCode,
  type TicketStatus,
} from "../db/schema";
import { looksLikeUuid } from "../inbox/ticket-id";

export {
  ACTION_STATES,
  ACTORS,
  AUDIT_ENTRY_KINDS,
  TICKET_STATUSES,
  type ActionState,
  type AuditEntryKind,
  type StatusActor,
  type SystemActor,
  type TicketStatus,
};

const actionState = z.enum(ACTION_STATES);
const ticketStatus = z.enum(TICKET_STATUSES);
const uuid = z.uuid();

/** Why an Operator rejected a Run's plan, picked from a fixed list. */
export const REJECT_REASONS = ["wrong_amount_or_items", "policy_disallows", "will_reply_myself", "other"] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/**
 * What an outside call returned for an Action, the evidence reconcile found, or why an Operator
 * rejected it. Every field is optional; nothing else is accepted.
 */
const actionStateDetail = z.strictObject({
  gmailMessageId: z.string().min(1).optional(),
  shopifyRefundId: z.string().min(1).optional(),
  shopifyJobId: z.string().min(1).optional(),
  /** The outside call's error, as it reported it. */
  error: z.string().min(1).optional(),
  reconcileEvidence: z.record(z.string(), z.json()).optional(),
  /** Only on an Operator's move to `rejected`. */
  rejectReason: z.enum(REJECT_REASONS).optional(),
});
export type ActionStateDetail = z.infer<typeof actionStateDetail>;

const fieldsOfEveryKind = {
  at: z.date(),
  ticketId: uuid,
  runId: uuid.nullish(),
  actor: z.enum(ACTORS),
  /** Required exactly when the actor is `operator`. */
  operatorId: uuid.nullish(),
  reasonCode: z.enum([...REASON_CODES, ...TICKET_REASON_CODES]).nullish(),
  note: z.string().min(1).nullish(),
  traceId: z.string().min(1).nullish(),
};

/** The states a new Action starts in: awaiting the Operator, or approved by the routing rules. */
const NEW_ACTION_STATES: readonly ActionState[] = ["awaiting_approval", "approved"];

const entrySchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...fieldsOfEveryKind,
      kind: z.literal("action_state"),
      actionId: uuid,
      /** Null for a creation. */
      fromState: actionState.nullable(),
      toState: actionState,
      detail: actionStateDetail.nullish(),
    }),
    z.strictObject({
      ...fieldsOfEveryKind,
      kind: z.literal("ticket_status"),
      /** Null only when ingestion opens a new Ticket in `processing`. */
      fromState: ticketStatus.nullable(),
      toState: ticketStatus,
    }),
    z.strictObject({
      ...fieldsOfEveryKind,
      kind: z.literal("reply_edited"),
      runId: uuid,
      actionId: uuid,
      fromState: actionState,
      toState: actionState,
    }),
    z.strictObject({
      ...fieldsOfEveryKind,
      kind: z.literal("send_retried"),
      /** The new Action. */
      actionId: uuid,
      /** The failed original it retries. */
      relatedActionId: uuid,
      fromState: actionState.nullable(),
      toState: actionState,
    }),
  ])
  .superRefine((entry, ctx) => {
    if (entry.actor === "operator" && !entry.operatorId) {
      ctx.addIssue({ code: "custom", path: ["operatorId"], message: "an operator entry must name the Operator" });
    }
    if (entry.actor !== "operator" && entry.operatorId) {
      ctx.addIssue({ code: "custom", path: ["operatorId"], message: `a ${entry.actor} entry must not name an Operator` });
    }
    const createsAction = (entry.kind === "action_state" || entry.kind === "send_retried") && entry.fromState === null;
    if (createsAction && !NEW_ACTION_STATES.includes(entry.toState)) {
      ctx.addIssue({ code: "custom", path: ["toState"], message: "a new Action starts awaiting_approval or approved" });
    }
    const opensTicket = entry.kind === "ticket_status" && entry.fromState === null;
    if (opensTicket && (entry.actor !== "ingestion" || entry.toState !== "processing")) {
      ctx.addIssue({ code: "custom", path: ["fromState"], message: "only ingestion opens a Ticket, in processing" });
    }
    if (entry.kind === "send_retried" && entry.actionId === entry.relatedActionId) {
      ctx.addIssue({ code: "custom", path: ["relatedActionId"], message: "a retry is a new Action, not the failed one" });
    }
    const operatorRejects = entry.kind === "action_state" && entry.actor === "operator" && entry.toState === "rejected";
    if (entry.kind === "action_state" && entry.detail?.rejectReason && !operatorRejects) {
      ctx.addIssue({ code: "custom", path: ["detail", "rejectReason"], message: "a reject reason belongs on an Operator's rejection" });
    }
    if (entry.kind === "reply_edited" && entry.fromState !== entry.toState) {
      ctx.addIssue({ code: "custom", path: ["toState"], message: "a reply edit leaves the Action's state as it was" });
    }
  });

/**
 * One audit entry to append. The kind decides which states it names and which ids it needs:
 * - `action_state`: an Action's state change; a creation has no `fromState` and goes to
 *   `awaiting_approval` or `approved`. `detail` holds what an outside call returned.
 * - `ticket_status`: a Ticket's status change; ingestion opening a new Ticket in `processing` has
 *   no `fromState`.
 * - `reply_edited`: an Operator edited the reply of a Run's `send_reply` Action.
 * - `send_retried`: `actionId` is the new Action that retries the failed `relatedActionId`.
 */
export type AuditEntryInput = z.input<typeof entrySchema>;

/**
 * Validates one audit entry and appends it on the given handle, which may be an open transaction;
 * it opens none of its own, so pass the transaction that makes the change being recorded and the
 * entry commits or rolls back with it. Throws on an invalid entry and writes nothing. Entries are
 * never updated or deleted. Returns the new entry's id, a UUIDv7.
 */
export async function appendAuditEntry(input: { db: Db; entry: AuditEntryInput }): Promise<{ id: string }> {
  const entry = entrySchema.parse(input.entry);
  const [row] = await input.db
    .insert(auditEntries)
    .values({
      at: entry.at,
      kind: entry.kind,
      ticketId: entry.ticketId,
      runId: entry.runId ?? null,
      actionId: "actionId" in entry ? entry.actionId : null,
      relatedActionId: "relatedActionId" in entry ? entry.relatedActionId : null,
      actor: entry.actor,
      operatorId: entry.operatorId ?? null,
      fromState: entry.fromState,
      toState: entry.toState,
      reasonCode: entry.reasonCode ?? null,
      note: entry.note ?? null,
      detail: "detail" in entry ? (entry.detail ?? null) : null,
      traceId: entry.traceId ?? null,
    })
    .returning({ id: auditEntries.id });
  return { id: row!.id };
}

/** One entry of a Ticket's trail, as read back. */
export interface AuditTrailEntry {
  id: string;
  at: Date;
  kind: AuditEntryKind;
  ticketId: string;
  runId: string | null;
  actionId: string | null;
  relatedActionId: string | null;
  actor: StatusActor;
  /** The Operator who acted, named even if since deactivated. Null for a system actor. */
  operator: { id: string; name: string } | null;
  /** A Ticket status for `ticket_status` entries, an Action state otherwise. Null for a creation. */
  fromState: ActionState | TicketStatus | null;
  toState: ActionState | TicketStatus;
  reasonCode: ReasonCode | TicketReasonCode | null;
  note: string | null;
  /** Only `action_state` entries carry detail. */
  detail: ActionStateDetail | null;
  traceId: string | null;
}

/** A Ticket's audit entries, oldest first, with the acting Operator's name joined in. */
export async function auditTrailForTicket(input: { db: Db; ticketId: string }): Promise<AuditTrailEntry[]> {
  if (!looksLikeUuid(input.ticketId)) return [];
  const rows = await input.db
    .select({ entry: auditEntries, operatorName: operators.name })
    .from(auditEntries)
    .leftJoin(operators, eq(operators.id, auditEntries.operatorId))
    .where(eq(auditEntries.ticketId, input.ticketId))
    .orderBy(asc(auditEntries.at), asc(auditEntries.id));
  return rows.map(({ entry, operatorName }) => ({
    id: entry.id,
    at: entry.at,
    kind: entry.kind,
    ticketId: entry.ticketId,
    runId: entry.runId,
    actionId: entry.actionId,
    relatedActionId: entry.relatedActionId,
    actor: entry.actor,
    operator: entry.operatorId === null ? null : { id: entry.operatorId, name: operatorName! },
    fromState: entry.fromState as ActionState | TicketStatus | null,
    toState: entry.toState as ActionState | TicketStatus,
    reasonCode: entry.reasonCode as ReasonCode | TicketReasonCode | null,
    note: entry.note,
    detail: entry.kind === "action_state" && entry.detail !== null ? actionStateDetail.parse(entry.detail) : null,
    traceId: entry.traceId,
  }));
}
