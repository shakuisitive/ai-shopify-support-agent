import { normaliseIp } from "../server/forwarded-for.mjs";

/** The IP recorded when the request carries no valid one. Every such request shares this counter. */
export const UNKNOWN_IP = "unknown";

/**
 * The IP that sign-in limits are counted against, from the X-Forwarded-For header the app sees.
 *
 * Without a trusted proxy, the start-up hook has already replaced whatever the client sent with
 * the socket address, so the header holds exactly that one address. Behind a trusted proxy, only
 * the rightmost entry counts: the one that proxy appended. Anything to its left came from the
 * client and may be made up. Anything that isn't a valid IP becomes "unknown", so client text is
 * never stored.
 */
export function clientIp(input: { forwardedFor: string | null; trustProxy: boolean }): string {
  const header = input.forwardedFor ?? "";
  const candidate = input.trustProxy ? (header.split(",").at(-1) ?? "") : header;
  return normaliseIp(candidate) ?? UNKNOWN_IP;
}
