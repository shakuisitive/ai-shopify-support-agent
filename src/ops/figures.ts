import { actionStateCounts, approvedRunEdits } from "../approval/cohort-actions";
import type { Db } from "../db/db";
import type { ActionState } from "../db/schema";
import type { TimeRange } from "../db/time-range";
import { firstReplyTimes, inboundMessageCount, ticketsCreatedIn, type CohortTicket, type FirstReply } from "../inbox/cohort";
import { REASON_TEXT } from "../inbox/reason-text";
import { standingsForTickets, type Resolution, type TicketStanding } from "../ledger/resolution";
import { costForTicketsCreatedIn } from "../ledger/runs";
import { appSpendMicros, cachedInputShare, withdrawnRunSpendMicros } from "../ledger/spend";
import { nearestRank } from "./percentile";

/** How much came in: the cohort's Tickets, the customer Messages they hold and the Runs made on them. */
export interface Volume {
  tickets: number;
  /** Every inbound Message of the cohort's Tickets, whenever it arrived. */
  inboundMessages: number;
  /** Every Run on the cohort's Tickets, whatever its outcome (error Runs included). */
  runs: number;
}

/**
 * Where each cohort Ticket stands, one place per Ticket, so the counts add up to the Tickets in:
 * its Resolution; Still open (no Resolution and not answered or closed); or No Resolution
 * (answered or closed with nothing sent and no decision).
 */
export type ResolutionRow = Resolution | "still_open" | "no_resolution";

/** A Reason code and how many handed-off Tickets it touched. */
export interface HandoffReason {
  code: string;
  tickets: number;
}

/**
 * How long customers waited for a first reply, from their first Message's Gmail time to the first
 * reply's (the agent's, or the Operator's from Gmail). Wall-clock milliseconds.
 */
export interface Speed {
  /** Tickets with a reply: the ones the timings are over. */
  replied: number;
  /** Median by nearest rank; null when no Ticket has a reply. */
  medianMs: number | null;
  /** 90th percentile by nearest rank; null when no Ticket has a reply. */
  p90Ms: number | null;
  /** No reply yet and not closed. */
  awaitingFirstReply: number;
  /** Closed with no reply: in neither the timings nor the awaiting count. */
  closedWithoutReply: number;
}

/**
 * Where an Action of the cohort stands: one of the six states it can end in, or in progress
 * (awaiting approval, approved or executing), so the rows add up to every Action. In the order the
 * report lists them: the end states as the Action state mapping orders them, then in progress.
 */
export const ACTION_ROWS = ["succeeded", "failed", "unknown", "rejected", "superseded", "stale", "in_progress"] as const satisfies readonly (ActionState | "in_progress")[];
export type ActionRow = (typeof ACTION_ROWS)[number];

/** What the cohort's Actions came to. */
export interface Actions {
  /** The cohort's Actions by where they stand now, a retried reply counted as an Action of its own. */
  byState: Record<ActionRow, number>;
  /** Runs the Operator approved from waiting; a Run the routing rules approved is not among them. */
  approvedRuns: number;
  /** Of the approved Runs, those approved with the Operator's edited reply in place of the draft. */
  editedRuns: number;
}

/**
 * What the cohort's Tickets cost, all from the stored per-call costs, whenever their Runs ran.
 * Amounts are whole micro-dollars.
 */
export interface CostFigures {
  /** Every Run's cost, the withdrawn ones included. */
  totalMicros: number;
  /** The total over the Tickets, rounded to a whole micro-dollar; null with no Tickets. */
  perTicketMicros: number | null;
  /**
   * The total over the Runs that called the model, rounded to a whole micro-dollar, so an error
   * Run or a budget-exhausted one doesn't pull it down; null when no Run called the model.
   */
  perRunMicros: number | null;
  runsWithModelCalls: number;
  /** The part of the total spent on withdrawn Runs (all their Actions superseded or stale). */
  withdrawnMicros: number;
  /** Cache reads over all input tokens, from 0 to 1; 0 with no input. */
  cachedInputShare: number;
  /** Every input token: uncached, cache reads and cache writes. */
  inputTokenTotal: number;
}

/**
 * What a support SaaS tool charging per resolution would have billed for the cohort, beside what
 * the model cost. Amounts are whole micro-dollars.
 */
export interface SaasComparison {
  /** The assumed fee per resolution, from config. */
  feeMicros: number;
  autoResolved: number;
  /** The auto-resolved Tickets times the fee. */
  saasMicros: number;
  /** Model spend on every Ticket of the cohort, handed-off ones included, so the comparison is conservative. */
  ourMicros: number;
}

/** One calendar day of the dashboard's bar: the Tickets created that day in the store timezone, by Resolution row. */
export interface DayResolution {
  /** `YYYY-MM-DD` in the store timezone. */
  date: string;
  resolution: Record<ResolutionRow, number>;
}

/** The Resolutions that mean a person was needed: a Ticket with one of them was handed off. */
export const HANDED_OFF: readonly Resolution[] = ["approved", "edited", "operator_handled"];

/**
 * Every figure the daily report and the dashboard show, as one plain object: the pages and the
 * Markdown render only this.
 */
export interface OpsFigures {
  volume: Volume;
  /** Tickets in each Resolution row, Resolution read from the Run ledger as the Ticket view reads it. */
  resolution: Record<ResolutionRow, number>;
  /**
   * The Reason codes behind the handed-off Tickets (Approved, Edited, Operator-handled), each counted
   * once per Ticket, most Tickets first, ties in the wording mapping's order. Empty when none was handed off.
   */
  whyHandedOff: HandoffReason[];
  speed: Speed;
  actions: Actions;
  cost: CostFigures;
  /** Model spend by model-call time in the range, whichever day each call's Ticket arrived. */
  spendIncurredMicros: number;
  /** Present only when a fee is set, so the pages never show a made-up default. */
  saas?: SaasComparison;
  /**
   * The cohort's Tickets by Resolution row for each of the days asked for, in their order, a day
   * with none included; a cohort Ticket created on a day not asked for is in no bar. Present only
   * when days are asked for (the dashboard), so the daily report stays as it was.
   */
  perDay?: DayResolution[];
}

/**
 * The figures for a cohort: the Tickets whose first customer Message arrived in `cohort`, as of
 * now. Reads only; computed on each call. `now`, `timeZone` and `saasFeeMicros` are taken here so
 * every figure the pages show is built from the same inputs.
 */
export async function opsFigures(input: {
  db: Db;
  cohort: TimeRange;
  now: Date;
  timeZone: string;
  /** The assumed per-resolution fee of a support SaaS tool, from config; null when unset. */
  saasFeeMicros: number | null;
  /** The calendar days (`YYYY-MM-DD`) to count Resolutions for, one bar each; leave out for no series. */
  barDays?: readonly string[];
}): Promise<OpsFigures> {
  const { db, cohort } = input;
  const [cohortTickets, inboundMessages, spendIncurredMicros, firstReplies, actionStates, runEdits, cohortCost, withdrawnMicros, cachedShare] = await Promise.all([
    ticketsCreatedIn({ db, cohort }),
    inboundMessageCount({ db, cohort }),
    appSpendMicros({ db, ...cohort }),
    firstReplyTimes({ db, cohort }),
    actionStateCounts({ db, cohort }),
    approvedRunEdits({ db, cohort }),
    costForTicketsCreatedIn({ db, cohort }),
    withdrawnRunSpendMicros({ db, cohort }),
    cachedInputShare({ db, cohort }),
  ]);
  const ticketIds = cohortTickets.map((ticket) => ticket.id);
  const standings = await standingsForTickets({ db, ticketIds });
  const resolution = countByRow(ticketIds, standings);
  return {
    volume: { tickets: ticketIds.length, inboundMessages, runs: cohortCost.runs },
    resolution,
    whyHandedOff: rankHandoffReasons(ticketIds, standings),
    speed: timeFirstReplies(firstReplies),
    actions: { byState: byActionRow(actionStates), approvedRuns: runEdits.approved, editedRuns: runEdits.edited },
    cost: {
      totalMicros: cohortCost.costMicros,
      perTicketMicros: meanMicros(cohortCost.costMicros, ticketIds.length),
      perRunMicros: meanMicros(cohortCost.costMicros, cohortCost.runsWithModelCalls),
      runsWithModelCalls: cohortCost.runsWithModelCalls,
      withdrawnMicros,
      cachedInputShare: cachedShare,
      inputTokenTotal: cohortCost.inputTokens.cacheRead + cohortCost.inputTokens.uncached + cohortCost.inputTokens.cacheWrite,
    },
    spendIncurredMicros,
    ...(input.saasFeeMicros === null ? {} : { saas: saasComparison(input.saasFeeMicros, resolution.auto_resolved, cohortCost.costMicros) }),
    ...(input.barDays === undefined ? {} : { perDay: resolutionsPerDay(input.barDays, cohortTickets, standings, input.timeZone) }),
  };
}

/** The auto-resolved Tickets times the fee, against the model spend on every Ticket of the cohort. */
const saasComparison = (feeMicros: number, autoResolved: number, ourMicros: number): SaasComparison => ({
  feeMicros,
  autoResolved,
  saasMicros: autoResolved * feeMicros,
  ourMicros,
});

/**
 * Groups the cohort's Tickets by the calendar day they were created in the store timezone and
 * counts each day's rows as the report does, every asked-for day present.
 */
function resolutionsPerDay(
  days: readonly string[],
  cohortTickets: readonly CohortTicket[],
  standings: ReadonlyMap<string, TicketStanding>,
  timeZone: string,
): DayResolution[] {
  const idsByDay = new Map<string, string[]>(days.map((date) => [date, []]));
  for (const ticket of cohortTickets) {
    const date = Temporal.Instant.fromEpochMilliseconds(ticket.createdAt.getTime()).toZonedDateTimeISO(timeZone).toPlainDate().toString();
    idsByDay.get(date)?.push(ticket.id);
  }
  return days.map((date) => ({ date, resolution: countByRow(idsByDay.get(date) ?? [], standings) }));
}

/**
 * Places each Ticket by the status its Resolution was derived from, so a Ticket that moves while the
 * report reads still lands in exactly one row. One gone since the cohort was read counts as Still open.
 */
function countByRow(ticketIds: readonly string[], standings: ReadonlyMap<string, TicketStanding>): Record<ResolutionRow, number> {
  const counts: Record<ResolutionRow, number> = {
    auto_resolved: 0,
    approved: 0,
    edited: 0,
    operator_handled: 0,
    still_open: 0,
    no_resolution: 0,
  };
  for (const id of ticketIds) {
    const standing = standings.get(id);
    if (standing?.resolution) counts[standing.resolution] += 1;
    else if (standing?.status === "answered" || standing?.status === "closed") counts.no_resolution += 1;
    else counts.still_open += 1;
  }
  return counts;
}

/** Where each code sits in the wording mapping; a code with no words goes after every one that has. */
const MAPPING_ORDER = new Map(Object.keys(REASON_TEXT).map((code, index) => [code, index]));
const mappingOrder = (code: string) => MAPPING_ORDER.get(code) ?? MAPPING_ORDER.size;

/** Counts each handed-off Ticket's codes once and ranks them by Tickets touched, ties in the mapping's order. */
function rankHandoffReasons(ticketIds: readonly string[], standings: ReadonlyMap<string, TicketStanding>): HandoffReason[] {
  const tickets = new Map<string, number>();
  for (const id of ticketIds) {
    const standing = standings.get(id);
    if (!standing?.resolution || !HANDED_OFF.includes(standing.resolution)) continue;
    for (const code of standing.handoffReasonCodes) tickets.set(code, (tickets.get(code) ?? 0) + 1);
  }
  return [...tickets]
    .map(([code, count]) => ({ code, tickets: count }))
    .sort((a, b) => b.tickets - a.tickets || mappingOrder(a.code) - mappingOrder(b.code) || a.code.localeCompare(b.code));
}

/** Times the Tickets that got a reply; counts the rest as awaiting, or on their own line when closed. */
function timeFirstReplies(firstReplies: readonly FirstReply[]): Speed {
  const waits: number[] = [];
  let awaitingFirstReply = 0;
  let closedWithoutReply = 0;
  for (const ticket of firstReplies) {
    if (ticket.firstReplyAt) waits.push(ticket.firstReplyAt.getTime() - ticket.firstInboundAt.getTime());
    else if (ticket.status === "closed") closedWithoutReply += 1;
    else awaitingFirstReply += 1;
  }
  return {
    replied: waits.length,
    medianMs: nearestRank(waits, 50),
    p90Ms: nearestRank(waits, 90),
    awaitingFirstReply,
    closedWithoutReply,
  };
}

/** Folds the three states an Action passes through on its way to an end into one in-progress row. */
function byActionRow(states: Record<ActionState, number>): Record<ActionRow, number> {
  return {
    succeeded: states.succeeded,
    failed: states.failed,
    unknown: states.unknown,
    rejected: states.rejected,
    superseded: states.superseded,
    stale: states.stale,
    in_progress: states.awaiting_approval + states.approved + states.executing,
  };
}

/** `total` over `count` to the nearest whole micro-dollar, or null when there is nothing to divide by. */
const meanMicros = (total: number, count: number): number | null => (count === 0 ? null : Math.round(total / count));
