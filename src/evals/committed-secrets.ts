/**
 * What may never be committed with the eval files: a real Gmail address (the demo customers' aliases
 * are Gmail), an OpenAI API key, or a Shopify access token or app secret.
 */
const PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: "a Gmail address", pattern: /@gmail\.com/i },
  // Only at the start of a token, so words like "desk-lamp" pass.
  { name: "an OpenAI API key", pattern: /(?<![a-z0-9])sk-/i },
  { name: "a Shopify access token", pattern: /shpat_/i },
  { name: "a Shopify app secret", pattern: /shpss_/i },
];

/** What kind of secret the text holds, never quoting it, or null when it holds none. */
export function findCommittedSecret(text: string): string | null {
  return PATTERNS.find(({ pattern }) => pattern.test(text))?.name ?? null;
}
