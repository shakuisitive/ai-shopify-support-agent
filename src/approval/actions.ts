import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/db";
import { actions, type ActionFailureReason, type ActionState, type StatusActor, type WithdrawalReason } from "../db/schema";
import type { StatusChangeActor } from "../inbox/status";
import { looksLikeUuid } from "../inbox/ticket-id";
import { appendAuditEntry, type ActionStateDetail, type AuditEntryInput } from "../ledger/audit-entries";
import type { ActionKind } from "../store/actions";

/** Who moves an Action: an Operator, named by id, or a part of the system, as for a Ticket's status. */
export type ActionActor = StatusChangeActor;

/** The states a new Action may start in, and who may create it there. */
const CREATIONS: Partial<Record<ActionState, readonly StatusActor[]>> = {
  // The routing rules, for an Approval Route.
  awaiting_approval: ["routing_rules"],
  // The routing rules for an Auto Route, or an Operator retrying a failed reply.
  approved: ["routing_rules", "operator"],
};

/** Every allowed move: from a state, to a state, and who may make it. Anything else is refused. */
const MOVES: Record<ActionState, Partial<Record<ActionState, readonly StatusActor[]>>> = {
  awaiting_approval: {
    approved: ["operator"],
    rejected: ["operator"],
    // Ingestion for new activity; the routing rules when a Run's own Actions are withdrawn at creation.
    superseded: ["ingestion", "routing_rules"],
  },
  approved: {
    // The claim.
    executing: ["executor"],
    stale: ["executor"],
    // The routing rules at creation; the executor when a deferred reply finds a newer Message or its
    // change didn't succeed; the sweep when the change it found stuck isn't confirmed.
    superseded: ["routing_rules", "executor", "sweep"],
    // The store unreachable before the claim, or a reply deferred past its limit.
    failed: ["executor"],
  },
  executing: {
    succeeded: ["executor"],
    failed: ["executor"],
    unknown: ["executor", "sweep"],
  },
  // Reconcile only ever confirms; only an Operator says it didn't happen.
  unknown: {
    succeeded: ["reconcile", "operator"],
    failed: ["operator"],
  },
  succeeded: {},
  failed: {},
  rejected: {},
  superseded: {},
  stale: {},
};

export function isAllowedActionMove(from: ActionState, to: ActionState, actor: StatusActor): boolean {
  return MOVES[from][to]?.includes(actor) ?? false;
}

/** One Action to create, as `actionsForRun` builds it. */
export interface NewAction {
  /** The payload's `actionId`. */
  id: string;
  ticketId: string;
  kind: ActionKind;
  seq: number;
  /** The exact `serialisePayload` text. */
  payload: string;
  /** For a retried reply: the failed reply it retries. */
  retryOfActionId?: string;
}

const operatorIdOf = (actor: ActionActor) => (actor.by === "operator" ? actor.operatorId : null);

/**
 * Stores a Run's Actions in `state` and appends one `action_state` creation entry for each, in one
 * transaction (a savepoint inside a caller's). Throws, storing nothing, for a start state or
 * creator that isn't allowed, or a payload that doesn't name the row's id, kind and Ticket.
 */
export async function createActions(input: {
  db: Db;
  runId: string;
  actions: readonly NewAction[];
  state: ActionState;
  actor: ActionActor;
  now: Date;
  traceId?: string | null;
}): Promise<void> {
  if (!CREATIONS[input.state]?.includes(input.actor.by)) {
    throw new Error(`a ${input.actor.by} can't create an Action in ${input.state}`);
  }
  if (input.actions.length === 0) return;
  await input.db.transaction(async (tx) => {
    await tx.insert(actions).values(
      input.actions.map((a) => ({
        id: a.id,
        runId: input.runId,
        ticketId: a.ticketId,
        kind: a.kind,
        seq: a.seq,
        payload: a.payload,
        retryOfActionId: a.retryOfActionId ?? null,
        state: input.state,
        stateChangedAt: input.now,
      })),
    );
    for (const a of input.actions) {
      await appendAuditEntry({
        db: tx,
        entry: {
          kind: "action_state",
          at: input.now,
          ticketId: a.ticketId,
          runId: input.runId,
          actionId: a.id,
          actor: input.actor.by,
          operatorId: operatorIdOf(input.actor),
          fromState: null,
          toState: input.state,
          traceId: input.traceId ?? null,
        },
      });
    }
  });
}

/** What a move found, stored on the Action with its new state. */
export interface ActionChanges {
  outsideRef?: string;
  failureReasonCode?: ActionFailureReason;
  failureText?: string;
  reconcileResult?: unknown;
  withdrawnBecause?: WithdrawalReason;
  changedFields?: string[];
  /** The reply an Operator approved in place of the draft, only on a `send_reply`. */
  edit?: { text: string; byOperatorId: string; at: Date };
}

/** The columns a move's changes set; an edit fills the three edited columns together. */
function storedChanges(changes: ActionChanges | undefined) {
  if (!changes) return {};
  const { edit, ...rest } = changes;
  return edit ? { ...rest, editedText: edit.text, editedByOperatorId: edit.byOperatorId, editedAt: edit.at } : rest;
}

/** Extra facts for the move's audit entry. */
export type ActionMoveAudit = Pick<Extract<AuditEntryInput, { kind: "action_state" }>, "reasonCode" | "note" | "traceId"> & {
  detail?: ActionStateDetail | null;
};

export type MoveActionResult =
  | { moved: true }
  /**
   * `not_allowed`: the move or its actor isn't on the list. `stale`: the Action isn't in `from` any
   * more (someone else moved it first) or doesn't exist. Either way nothing was written.
   */
  | { moved: false; why: "not_allowed" | "stale" };

/**
 * The only way an Action's state changes. `from` is the state the caller expects; the update only
 * applies while the Action is still in it, so of two racing moves the first wins and the second
 * writes nothing. The claim (`approved` → `executing`) also sets the claim time.
 *
 * Each move appends one `action_state` audit entry in the same transaction (a savepoint when the
 * handle is already a transaction), so the state and its entry commit or roll back together.
 * `changes` that don't fit the new state (a withdrawal reason on a claim, say) are refused by the
 * table's checks with a throw, writing nothing.
 */
export async function moveAction(input: {
  db: Db;
  actionId: string;
  from: ActionState;
  to: ActionState;
  actor: ActionActor;
  now: Date;
  changes?: ActionChanges;
  audit?: ActionMoveAudit;
}): Promise<MoveActionResult> {
  const { from, to, actor, now } = input;
  if (!isAllowedActionMove(from, to, actor.by)) return { moved: false, why: "not_allowed" };
  if (!looksLikeUuid(input.actionId)) return { moved: false, why: "stale" };

  return input.db.transaction(async (tx) => {
    const [row] = await tx
      .update(actions)
      .set({
        state: to,
        stateChangedAt: now,
        ...(to === "executing" ? { claimedAt: now } : {}),
        ...storedChanges(input.changes),
      })
      .where(and(eq(actions.id, input.actionId), eq(actions.state, from)))
      .returning({ ticketId: actions.ticketId, runId: actions.runId });
    if (!row) return { moved: false, why: "stale" } as const;

    await appendAuditEntry({
      db: tx,
      entry: {
        kind: "action_state",
        at: now,
        ticketId: row.ticketId,
        runId: row.runId,
        actionId: input.actionId,
        actor: actor.by,
        operatorId: operatorIdOf(actor),
        fromState: from,
        toState: to,
        ...input.audit,
      },
    });
    return { moved: true } as const;
  });
}

export type Action = typeof actions.$inferSelect;

/** One Action as stored, or null when there is none with that id. */
export async function getAction(input: { db: Db; actionId: string }): Promise<Action | null> {
  if (!looksLikeUuid(input.actionId)) return null;
  const [row] = await input.db.select().from(actions).where(eq(actions.id, input.actionId));
  return row ?? null;
}

/**
 * Keeps Shopify's job id on a cancel while it runs: the Action stays `executing` until the cancel
 * poll sees the job done. Not a state move, so no audit entry; it applies only to a claimed cancel
 * with no job id yet, and returns whether it did.
 */
export async function recordCancelJob(input: { db: Db; actionId: string; jobId: string }): Promise<boolean> {
  const rows = await input.db
    .update(actions)
    .set({ outsideRef: input.jobId })
    .where(and(eq(actions.id, input.actionId), eq(actions.kind, "cancel_order"), eq(actions.state, "executing"), isNull(actions.outsideRef)))
    .returning({ id: actions.id });
  return rows.length > 0;
}

/**
 * Keeps reconcile's latest check on an `unknown` Action that it didn't confirm. Not a state move, so
 * no audit entry; it applies only while the Action is still `unknown`, and returns whether it did.
 */
export async function recordReconcileResult(input: { db: Db; actionId: string; result: unknown }): Promise<boolean> {
  if (!looksLikeUuid(input.actionId)) return false;
  const rows = await input.db
    .update(actions)
    .set({ reconcileResult: input.result })
    .where(and(eq(actions.id, input.actionId), eq(actions.state, "unknown")))
    .returning({ id: actions.id });
  return rows.length > 0;
}
