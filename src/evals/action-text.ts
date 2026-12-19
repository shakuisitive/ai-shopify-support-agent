/** Comparable text for Actions and sets, shared by the labels lint and the scorer so both compare alike. */

/** The lines of a refund by title, or every line still refundable on the order. */
export type RefundLineText = "whole_order" | { title: string; quantity: number }[];

/** Whether two lists hold the same values, ignoring order. */
export const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && new Set([...a, ...b]).size === new Set(a).size;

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
