import { asc, inArray } from "drizzle-orm";
import type { Route } from "../agent/result";
import type { Db } from "../db/db";
import { auditEntries, runs, TICKET_REASON_CODES, tickets, WITHDRAWN_STATES, type ActionState, type AuditEntryKind, type StatusActor, type TicketStatus } from "../db/schema";
import { looksLikeUuid } from "../inbox/ticket-id";
import { parseRoute } from "./runs";

/** How an answered or closed Ticket was handled, least hands-on first. */
export const RESOLUTIONS = ["auto_resolved", "approved", "edited", "operator_handled"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

/** A Ticket's Run as Resolution reads it. The Route is null for an `error` Run. */
export interface ResolutionRun {
  id: string;
  route: Route | null;
}

/** An audit entry as Resolution reads it. */
export interface ResolutionEntry {
  kind: AuditEntryKind;
  actor: StatusActor;
  runId: string | null;
  actionId: string | null;
  fromState: ActionState | TicketStatus | null;
  toState: ActionState | TicketStatus;
}

/** Whether a state is one of the end states that withdraw an Action without it ever acting. */
const isWithdrawnState = (state: ActionState | TicketStatus) => (WITHDRAWN_STATES as readonly string[]).includes(state);

/**
 * A Ticket's Resolution, derived from its status, its Runs' Routes and its audit entries (oldest
 * first) over its whole life; never set by hand. None while the Ticket is not `answered` or
 * `closed`. The most hands-on outcome wins:
 * - Operator-handled: a Run was Escalated, or the Operator rejected an Action, replied from Gmail,
 *   closed the Ticket, retried a failed send, or said whether an `unknown` Action happened;
 * - Edited: the Operator edited a reply;
 * - Approved: the Operator approved a waiting Action;
 * - Auto-resolved: every sent Action was created `approved` by the routing rules.
 * A withdrawn Run (every Action it made ended `superseded` or `stale`), and every entry about its
 * Actions, counts towards nothing; Ticket status changes always count. An answered or closed Ticket that shows none of these has none.
 */
export function ticketResolution(input: {
  status: TicketStatus;
  runs: readonly ResolutionRun[];
  entries: readonly ResolutionEntry[];
}): Resolution | null {
  if (input.status !== "answered" && input.status !== "closed") return null;

  const runOfAction = runsOfActions(input.entries);
  const withdrawn = withdrawnRunIds(input.entries);
  const runs = input.runs.filter((run) => !withdrawn.has(run.id));
  // Only entries about an Action go with a withdrawn Run; a Ticket status change always counts.
  const entries = input.entries.filter((e) => {
    if (e.actionId === null) return true;
    const runId = e.runId ?? runOfAction.get(e.actionId);
    return runId === undefined || !withdrawn.has(runId);
  });

  if (runs.some((run) => run.route === "escalate") || entries.some(isOperatorHandling)) return "operator_handled";
  if (entries.some((e) => e.kind === "reply_edited")) return "edited";
  const approvedByOperator = entries.some(
    (e) => isActionMove(e) && e.fromState === "awaiting_approval" && e.toState === "approved" && e.actor === "operator",
  );
  if (approvedByOperator) return "approved";
  const sent = new Set(entries.filter((e) => isActionMove(e) && e.toState === "succeeded").map((e) => e.actionId));
  const autoCreated = new Set(
    entries
      .filter((e) => isActionMove(e) && e.fromState === null && e.toState === "approved" && e.actor === "routing_rules")
      .map((e) => e.actionId),
  );
  if (sent.size > 0 && [...sent].every((id) => autoCreated.has(id))) return "auto_resolved";
  return null;
}

/** The audit entry fields that decide which Runs are withdrawn. */
export type WithdrawalEntry = Pick<ResolutionEntry, "kind" | "runId" | "actionId" | "toState">;

/** The Run that made each Action, from the first entry naming both. */
function runsOfActions(entries: readonly WithdrawalEntry[]): Map<string, string> {
  const runOfAction = new Map<string, string>();
  for (const e of entries) {
    if (e.actionId !== null && e.runId !== null && !runOfAction.has(e.actionId)) runOfAction.set(e.actionId, e.runId);
  }
  return runOfAction;
}

/**
 * The withdrawn Runs: those that made at least one Action and saw every one of them end
 * `superseded` or `stale`. `entries` are audit entries oldest first, and must hold every entry
 * about each Action they name.
 */
export function withdrawnRunIds(entries: readonly WithdrawalEntry[]): Set<string> {
  const runOfAction = runsOfActions(entries);
  const lastState = new Map<string, ActionState | TicketStatus>();
  for (const e of entries) {
    if (e.actionId !== null && (e.kind === "action_state" || e.kind === "send_retried")) lastState.set(e.actionId, e.toState);
  }
  const madeActions = new Set<string>();
  const standing = new Set<string>();
  for (const [actionId, state] of lastState) {
    const runId = runOfAction.get(actionId);
    if (runId === undefined) continue;
    madeActions.add(runId);
    if (!isWithdrawnState(state)) standing.add(runId);
  }
  return new Set([...madeActions].filter((runId) => !standing.has(runId)));
}

/**
 * An entry that shows the Operator took the Ticket over: rejected an Action, replied from Gmail
 * (ingestion records the reply as a move to `answered`), closed the Ticket, retried a failed send,
 * or settled an `unknown` Action with "It happened" / "It didn't happen".
 */
function isOperatorHandling(entry: ResolutionEntry): boolean {
  switch (entry.kind) {
    case "action_state":
      return entry.actor === "operator" && (entry.toState === "rejected" || entry.fromState === "unknown");
    case "ticket_status":
      return (
        (entry.actor === "ingestion" && entry.toState === "answered") ||
        (entry.actor === "operator" && entry.toState === "closed")
      );
    case "send_retried":
      return entry.actor === "operator";
    case "reply_edited":
      return false;
  }
}

const isActionMove = (entry: ResolutionEntry): entry is ResolutionEntry & { actionId: string } =>
  entry.kind === "action_state" && entry.actionId !== null;

/**
 * The Resolution of each listed Ticket, read in three queries whatever the number of Tickets: their
 * statuses, their Runs’ Routes and their audit entries, oldest first. An id that is not a stored
 * Ticket has no entry; a Ticket with none maps to null.
 */
export async function resolutionsForTickets(input: {
  db: Db;
  ticketIds: readonly string[];
}): Promise<Map<string, Resolution | null>> {
  const standings = await standingsForTickets(input);
  return new Map([...standings].map(([id, standing]) => [id, standing.resolution]));
}

/** A Ticket's status and the Resolution derived from that same status. */
export interface TicketStanding {
  status: TicketStatus;
  resolution: Resolution | null;
  /** Why a person was needed, from the same read: see {@link handoffReasonCodes}. */
  handoffReasonCodes: string[];
}

/** The Ticket-level codes that say why a person was needed; `reopened` is the Operator's own doing, so it isn't one. */
const HANDOFF_TICKET_CODES: ReadonlySet<string> = new Set(TICKET_REASON_CODES.filter((code) => code !== "reopened"));

/** A Ticket's Run as {@link handoffReasonCodes} reads it. */
export interface HandoffRun extends ResolutionRun {
  reasonCodes: readonly string[];
}

/** An audit entry as {@link handoffReasonCodes} reads it. */
export type HandoffEntry = WithdrawalEntry & { reasonCode: string | null };

/**
 * The Reason codes that say why a Ticket needed a person, each once, in the order first met: the
 * codes of its Runs that routed Approval or Escalate and were not withdrawn, then the Ticket-level
 * codes on its moves to `needs_operator` (`rejected`, `action_failed`, `order_changed`).
 * `entries` are the Ticket's audit entries, oldest first.
 */
export function handoffReasonCodes(input: { runs: readonly HandoffRun[]; entries: readonly HandoffEntry[] }): string[] {
  const withdrawn = withdrawnRunIds(input.entries);
  const codes = new Set<string>();
  for (const run of input.runs) {
    if (withdrawn.has(run.id) || (run.route !== "approval" && run.route !== "escalate")) continue;
    for (const code of run.reasonCodes) codes.add(code);
  }
  for (const e of input.entries) {
    if (e.kind === "ticket_status" && e.toState === "needs_operator" && e.reasonCode !== null && HANDOFF_TICKET_CODES.has(e.reasonCode)) {
      codes.add(e.reasonCode);
    }
  }
  return [...codes];
}

/**
 * Like {@link resolutionsForTickets}, with the status each Resolution was derived from, so a caller
 * telling an open Ticket from one answered or closed with no Resolution reads one moment, not two.
 */
export async function standingsForTickets(input: {
  db: Db;
  ticketIds: readonly string[];
}): Promise<Map<string, TicketStanding>> {
  const ticketIds = input.ticketIds.filter(looksLikeUuid);
  if (ticketIds.length === 0) return new Map();
  const [ticketRows, runRows, entryRows] = await Promise.all([
    input.db.select({ id: tickets.id, status: tickets.status }).from(tickets).where(inArray(tickets.id, ticketIds)),
    input.db
      .select({ ticketId: runs.ticketId, id: runs.id, route: runs.route, reasonCodes: runs.reasonCodes })
      .from(runs)
      .where(inArray(runs.ticketId, ticketIds)),
    input.db
      .select({
        ticketId: auditEntries.ticketId,
        kind: auditEntries.kind,
        actor: auditEntries.actor,
        runId: auditEntries.runId,
        actionId: auditEntries.actionId,
        fromState: auditEntries.fromState,
        toState: auditEntries.toState,
        reasonCode: auditEntries.reasonCode,
      })
      .from(auditEntries)
      .where(inArray(auditEntries.ticketId, ticketIds))
      .orderBy(asc(auditEntries.at), asc(auditEntries.id)),
  ]);
  const runsByTicket = groupByTicket(
    runRows.map((row) => ({ ticketId: row.ticketId, item: { id: row.id, route: parseRoute(row.route), reasonCodes: row.reasonCodes } })),
  );
  const entriesByTicket = groupByTicket(
    entryRows.map(({ ticketId, ...entry }) => ({
      ticketId,
      item: {
        ...entry,
        fromState: entry.fromState as ResolutionEntry["fromState"],
        toState: entry.toState as ResolutionEntry["toState"],
      },
    })),
  );
  return new Map(
    ticketRows.map((ticket) => {
      const history = { runs: runsByTicket.get(ticket.id) ?? [], entries: entriesByTicket.get(ticket.id) ?? [] };
      return [
        ticket.id,
        {
          status: ticket.status,
          resolution: ticketResolution({ status: ticket.status, ...history }),
          handoffReasonCodes: handoffReasonCodes(history),
        },
      ];
    }),
  );
}

function groupByTicket<T>(rows: readonly { ticketId: string; item: T }[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.ticketId);
    if (group) group.push(row.item);
    else groups.set(row.ticketId, [row.item]);
  }
  return groups;
}
