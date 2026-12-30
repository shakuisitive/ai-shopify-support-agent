import type { Db } from "../db/db";
import type { TimeRange } from "../db/time-range";
import { inboundMessageCount, ticketIdsCreatedIn } from "../inbox/cohort";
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
 * Every figure the daily report and the dashboard show, as one plain object: the pages and the
 * Markdown render only this.
 */
export interface OpsFigures {
  volume: Volume;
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
  const [ticketIds, inboundMessages, runs, spendIncurredMicros] = await Promise.all([
    ticketIdsCreatedIn({ db, cohort }),
    inboundMessageCount({ db, cohort }),
    runCountForTicketsCreatedIn({ db, cohort }),
    appSpendMicros({ db, ...cohort }),
  ]);
  return {
    volume: { tickets: ticketIds.length, inboundMessages, runs },
    spendIncurredMicros,
  };
}
