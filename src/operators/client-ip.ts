/**
 * The IP that sign-in limits are counted against. X-Forwarded-For is written by whoever sends the
 * request, so it is read only behind a trusted reverse proxy, and then only its rightmost entry:
 * the one that proxy appended. Anything to its left came from the client and may be made up.
 */
export function clientIp(input: { socketIp: string; forwardedFor: string | null; trustProxy: boolean }): string {
  if (!input.trustProxy) return input.socketIp;
  const entries = (input.forwardedFor ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return entries.at(-1) ?? input.socketIp;
}
