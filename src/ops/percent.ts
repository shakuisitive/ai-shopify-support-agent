/**
 * `part` as a whole-number share of `base` ("33%"), or "—" when there is nothing to divide by. The
 * pages always print the count beside it, so a rounded share never stands alone.
 */
export function percentText(part: number, base: number): string {
  if (base === 0) return "—";
  return `${Math.round((part / base) * 100)}%`;
}
