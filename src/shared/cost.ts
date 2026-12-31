const CENT = 10_000;
const DOLLAR = 1_000_000;

/** Rounds whole micro-dollars half up to a multiple of `step`, in integers so no float error decides a half. */
const roundTo = (micros: number, step: number) => Math.round(micros / step) * step;

const digitCount = (micros: number) => String(micros).length;

/**
 * A stored cost in whole micro-dollars ($0.000001 each), printed for the app's pages: "$0" for
 * nothing, two significant digits under one cent ("$0.00039"), four decimals from one cent to
 * under $1 ("$0.0124"), and dollars and cents from $1 ("$1.24"). A cost that rounds up into the
 * next band prints in that band's style. It only formats; it never recomputes a cost.
 */
export function formatCost(micros: number): string {
  if (micros === 0) return "$0";
  if (micros < CENT) {
    // Keep the two leading micro-dollar digits; rounding can add a digit (995 → 1,000).
    const rounded = roundTo(micros, 10 ** Math.max(0, digitCount(micros) - 2));
    if (rounded < CENT) {
      // A micro-dollar is the sixth decimal, so a value of n digits shows its second digit at decimal 8 - n.
      return `$${(rounded / DOLLAR).toFixed(8 - digitCount(rounded))}`;
    }
  }
  if (micros < DOLLAR) {
    const rounded = roundTo(micros, 100);
    if (rounded < DOLLAR) return `$${(rounded / DOLLAR).toFixed(4)}`;
  }
  return dollarsAndCents(micros);
}

/** Whether an amount in micro-dollars is a whole number of cents. */
export const isWholeCents = (micros: number): boolean => micros % CENT === 0;

/** An amount in dollars and cents, rounded half up to the cent: "$0.99", "$1,250.00". */
export function dollarsAndCents(micros: number): string {
  const dollars = roundTo(micros, CENT) / DOLLAR;
  return `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The exact stored amount, for the hover title on every cost `formatCost` prints: "386 micro-dollars". */
export const costTitle = (micros: number): string =>
  `${micros.toLocaleString("en-US")} micro-dollar${micros === 1 ? "" : "s"}`;

/** A stored cost as printed, with the exact micro-dollar amount for its hover title. */
export interface Cost {
  text: string;
  title: string;
}

/** A stored cost ready for a page: its printed text and its hover title. */
export const printedCost = (micros: number): Cost => ({ text: formatCost(micros), title: costTitle(micros) });
