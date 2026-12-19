/** Comparable text for Actions and sets, shared by the labels lint and the scorer so both compare alike. */

/** The lines of a refund by title, or every line still refundable on the order. */
export type RefundLineText = "whole_order" | { title: string; quantity: number }[];

/** Whether two lists hold the same values the same number of times, ignoring order. */
export function sameItems(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const [x, y] = [[...a].sort(), [...b].sort()];
  return x.every((v, i) => v === y[i]);
}

/**
 * An Action as comparable text: its kind, its order key and, for a refund, its lines. Lines with one
 * title count as one line of their total quantity, since a title is all a label has.
 */
export function describeAction(kind: string, orderKey: string, lines: RefundLineText | undefined): string {
  if (lines === undefined) return `${kind} on ${orderKey}`;
  if (lines === "whole_order") return `${kind} on ${orderKey} (whole order)`;
  const byTitle = new Map<string, number>();
  for (const l of lines) byTitle.set(l.title, (byTitle.get(l.title) ?? 0) + l.quantity);
  const text = [...byTitle].map(([title, quantity]) => `${title} ×${quantity}`).sort();
  return `${kind} on ${orderKey} (${text.join(", ")})`;
}
