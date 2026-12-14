/**
 * Turns customer-written text ("order 5001", "#5001") into Shopify's order
 * name ("#5001"). Returns null when there is not exactly one candidate number.
 */
export function normaliseOrderNumber(raw: string): string | null {
  const matches = [...raw.matchAll(/(?<![\w])#?(\d{3,})(?![\w])/g)];
  if (matches.length !== 1) return null;
  return `#${matches[0]![1]}`;
}
