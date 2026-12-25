// No imports on purpose: route handlers call this before anything else, and it has nothing to look up.

/**
 * Whether a request came from this site: the Origin header's host (with its port) must equal the
 * Host header. A missing, opaque ("null") or malformed Origin fails, so a data-changing route
 * handler refuses anything it can't place. Server actions don't use this. They keep the
 * framework's own check, which compares the same two headers.
 */
export function isSameOrigin(input: { origin: string | null; host: string | null }): boolean {
  if (!input.origin || !input.host) return false;
  let originHost: string;
  try {
    originHost = new URL(input.origin).host;
  } catch {
    return false;
  }
  return originHost !== "" && originHost === input.host.toLowerCase();
}
