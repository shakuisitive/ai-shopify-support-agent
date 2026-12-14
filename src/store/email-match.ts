import type { OrderRef } from "./snapshot";

export const DEFAULT_EMAIL_LOOKUP_LIMIT = 10;

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Keeps exact address matches, newest first, up to `limit`. */
export function selectEmailMatches(refs: OrderRef[], email: string, limit: number = DEFAULT_EMAIL_LOOKUP_LIMIT): OrderRef[] {
  const wanted = normaliseEmail(email);
  return refs
    .filter((r) => r.email !== null && normaliseEmail(r.email) === wanted)
    .sort((a, b) => Date.parse(b.processedAt) - Date.parse(a.processedAt))
    .slice(0, limit);
}
