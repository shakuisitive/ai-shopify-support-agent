const CENT = 10_000;
const DOLLAR = 1_000_000;

/** Rounds whole micro-dollars half up to a multiple of `step`, in integers so no float error decides a half. */
const roundTo = (micros: number, step: number) => Math.round(micros / step) * step;

/**
 * A stored cost in whole micro-dollars ($0.000001 each), printed for the app's pages: "$0" for
 * nothing, two significant digits under one cent ("$0.00039"), four decimals from one cent to
 * under $1 ("$0.0124"), and dollars and cents from $1 ("$1.24"). A cost that rounds up into the
 * next band prints in that band's style. It only formats; it never recomputes a cost.
 */
export function formatCost(micros: number): string {
  if (micros === 0) return "$0";
  if (micros < CENT) {
    const step = 10 ** Math.max(0, String(micros).length - 2);
    const rounded = roundTo(micros, step);
    if (rounded < CENT) {
      // Two significant digits of a value with `digits` micro-dollar digits need 8 - digits decimals.
      return `$${(rounded / DOLLAR).toFixed(8 - String(rounded).length)}`;
    }
  }
  if (micros < DOLLAR) {
    const rounded = roundTo(micros, 100);
    if (rounded < DOLLAR) return `$${(rounded / DOLLAR).toFixed(4)}`;
  }
  const dollars = roundTo(micros, CENT) / DOLLAR;
  return `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The exact stored amount, for the hover title on every cost `formatCost` prints: "386 micro-dollars". */
export const costTitle = (micros: number): string =>
  `${micros.toLocaleString("en-US")} micro-dollar${micros === 1 ? "" : "s"}`;
