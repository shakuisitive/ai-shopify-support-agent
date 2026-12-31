import { costTitle, formatCost, printedCost, type Cost } from "../shared/cost";
import { countText, plural } from "./count-text";
import type { SaasComparison } from "./figures";

/** The panel's title, the names of its two sides and their notes, shared by the page and the copied Markdown. */
export const SAAS_LABELS = {
  title: "Against a fee per auto-resolved Ticket",
  saas: "at the assumed fee",
  ours: "model spend on all these Tickets, handed-off ones included",
  perTicket: "per auto-resolved Ticket",
  /** What the fee is: an assumption the person setting up the app looked up, never a quoted price. */
  fee: "assumed fee, set in config",
  /** What our side leaves out, so the comparison claims nothing it can't back. */
  oursNote: "model spend only; hosting not included",
} as const;

/** Below this many times cheaper, "times less" says little, so the difference is given in dollars. */
const TIMES_FROM = 2;

const CENT_MICROS = 10_000;

/**
 * The fee as the person setting up the app typed it: dollars and cents when it is a whole number of
 * cents ("$0.99", "$2.00"), else the shared cost rule, so no digit the setting holds is dropped.
 */
function feeText(micros: number): string {
  if (micros === 0 || micros % CENT_MICROS !== 0) return formatCost(micros);
  return `$${(micros / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The fee as printed, with the exact micro-dollar amount for its hover title. */
const printedFee = (micros: number): Cost => ({ text: feeText(micros), title: costTitle(micros) });

export type SaasBlock =
  | {
      kind: "compared";
      saas: Cost;
      /** What the SaaS side multiplies: "3 auto-resolved Tickets × $0.99". */
      saasBase: string;
      ours: Cost;
      /** One plain sentence: "The model cost 2,475 times less." */
      difference: string;
    }
  | {
      /** No Ticket was auto-resolved: the panel says so instead of $0 against $0. */
      kind: "nothing_to_compare";
      fee: Cost;
      message: string;
    };

/**
 * The SaaS comparison in the report's words. Every amount but the fee itself goes through the shared
 * cost formatter; a "times less" figure is rounded down, so the gap is never overstated.
 */
export function saasBlock(saas: SaasComparison): SaasBlock {
  if (saas.autoResolved === 0) {
    return {
      kind: "nothing_to_compare",
      fee: printedFee(saas.feeMicros),
      message: "No Ticket was auto-resolved, so a fee per auto-resolved Ticket would have charged nothing to compare against.",
    };
  }
  return {
    kind: "compared",
    saas: printedCost(saas.saasMicros),
    saasBase: `${plural(saas.autoResolved, "auto-resolved Ticket", "auto-resolved Tickets")} × ${feeText(saas.feeMicros)}`,
    ours: printedCost(saas.ourMicros),
    difference: `The model cost ${difference(saas.saasMicros, saas.ourMicros)}.`,
  };
}

function difference(saasMicros: number, ourMicros: number): string {
  if (ourMicros === saasMicros) return "the same";
  if (ourMicros > saasMicros) return `${formatCost(ourMicros - saasMicros)} more`;
  const times = ourMicros === 0 ? 0 : Math.floor(saasMicros / ourMicros);
  return times >= TIMES_FROM ? `${countText(times)} times less` : `${formatCost(saasMicros - ourMicros)} less`;
}
