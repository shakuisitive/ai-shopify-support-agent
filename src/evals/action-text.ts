/** Comparable text for Actions and sets, shared by the labels lint and the scorer so both compare alike. */

/** The lines of a refund by title, or every line still refundable on the order. */
export type RefundLineText = "whole_order" | { title: string; quantity: number }[];

/** Where an address change sends the order. */
export interface DestinationText {
  provinceCode: string | null;
  countryCode: string;
}

/** Whether two lists hold the same values the same number of times, ignoring order. */
export function sameItems(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const [x, y] = [[...a].sort(), [...b].sort()];
  return x.every((v, i) => v === y[i]);
}

/**
 * An Action as comparable text: its kind, its order key and, for a refund, its lines, or for an address
 * change, its province and country. Lines with one title count as one line of their total quantity,
 * since a title is all a label has.
 */
export function describeAction(kind: string, orderKey: string, detail: RefundLineText | DestinationText | undefined): string {
  if (detail === undefined) return `${kind} on ${orderKey}`;
  if (detail === "whole_order") return `${kind} on ${orderKey} (whole order)`;
  if (!Array.isArray(detail)) return `${kind} on ${orderKey} (to ${[detail.provinceCode, detail.countryCode].filter((p) => p !== null).join(", ")})`;
  const byTitle = new Map<string, number>();
  for (const l of detail) byTitle.set(l.title, (byTitle.get(l.title) ?? 0) + l.quantity);
  const text = [...byTitle].map(([title, quantity]) => `${title} ×${quantity}`).sort();
  return `${kind} on ${orderKey} (${text.join(", ")})`;
}
