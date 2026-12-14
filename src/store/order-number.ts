/**
 * Turns customer-written text ("order 5001", "#5001") into Shopify's order
 * name ("#5001"). Returns null when there is not exactly one candidate number.
 */
export function normaliseOrderNumber(raw: string): string | null {
  const matches = [...raw.matchAll(/(?<![\w])#?(\d{3,})(?![\w])/g)];
  if (matches.length !== 1) return null;
  return `#${matches[0]![1]}`;
}

/**
 * Every order number in a short piece of text, each as Shopify's name ("#5001"), in the order
 * written. A repeated number is repeated in the result. Empty when there is none.
 */
export function splitOrderNumbers(raw: string): string[] {
  return [...raw.matchAll(/(?<![\w])#?(\d{3,})(?![\w])/g)].map((m) => `#${m[1]}`);
}
