/**
 * The `p`th percentile by nearest rank: the value at rank ⌈p/100 × n⌉ in ascending order, so it is
 * always one of the values, never an average of two. Null when there are none.
 */
export function nearestRank(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p * sorted.length) / 100));
  return sorted[rank - 1]!;
}
