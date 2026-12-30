import type { Db } from "../db/db";
import type { TicketStatus } from "../db/schema";
import type { TimeRange } from "../db/time-range";
import { inboundMessageCount, ticketsCreatedIn } from "../inbox/cohort";
import { resolutionsForTickets, type Resolution } from "../ledger/resolution";
import { runCountForTicketsCreatedIn } from "../ledger/runs";
import { appSpendMicros } from "../ledger/spend";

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

/**
 * Every figure the daily report and the dashboard show, as one plain object: the pages and the
 * Markdown render only this.
 */
export interface OpsFigures {
  volume: Volume;
  /** Tickets in each Resolution row, Resolution read from the Run ledger as the Ticket view reads it. */
  resolution: Record<ResolutionRow, number>;
  /** Model spend by model-call time in the range, whichever day each call's Ticket arrived. */
  spendIncurredMicros: number;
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
}): Promise<OpsFigures> {
  const { db, cohort } = input;
  const [cohortTickets, inboundMessages, runs, spendIncurredMicros] = await Promise.all([
    ticketsCreatedIn({ db, cohort }),
    inboundMessageCount({ db, cohort }),
    runCountForTicketsCreatedIn({ db, cohort }),
    appSpendMicros({ db, ...cohort }),
  ]);
  const resolutions = await resolutionsForTickets({ db, ticketIds: cohortTickets.map((t) => t.id) });
  return {
    volume: { tickets: cohortTickets.length, inboundMessages, runs },
    resolution: countByRow(cohortTickets, resolutions),
    spendIncurredMicros,
  };
}

function countByRow(
  cohortTickets: readonly { id: string; status: TicketStatus }[],
  resolutions: ReadonlyMap<string, Resolution | null>,
): Record<ResolutionRow, number> {
  const counts: Record<ResolutionRow, number> = {
    auto_resolved: 0,
    approved: 0,
    edited: 0,
    operator_handled: 0,
    still_open: 0,
    no_resolution: 0,
  };
  for (const ticket of cohortTickets) {
    const resolution = resolutions.get(ticket.id) ?? null;
    if (resolution !== null) counts[resolution] += 1;
    else if (ticket.status === "answered" || ticket.status === "closed") counts.no_resolution += 1;
    else counts.still_open += 1;
  }
  return counts;
}
