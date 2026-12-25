// Plain JavaScript with only Node built-ins, so the start-up hook can load it before Next.js
// starts, with no build step. The app imports it too, so both agree on what an IP looks like.
import { isIP } from "node:net";

const IPV4_MAPPED_PREFIX = "::ffff:";

/**
 * The IP in `value`, or null when it isn't exactly one IPv4 or IPv6 address. An IPv6-mapped IPv4
 * address (how a dual-stack socket reports an IPv4 client) comes back as plain IPv4, so one
 * client has one spelling.
 * @param {string} value
 * @returns {string | null}
 */
export function normaliseIp(value) {
  let ip = value.trim();
  if (ip.toLowerCase().startsWith(IPV4_MAPPED_PREFIX) && isIP(ip.slice(IPV4_MAPPED_PREFIX.length)) === 4) {
    ip = ip.slice(IPV4_MAPPED_PREFIX.length);
  }
  return isIP(ip) === 0 ? null : ip;
}

/**
 * The X-Forwarded-For value the app should see, or undefined for none. Behind a trusted proxy the
 * header passes through as it arrived. Otherwise whatever the client sent is replaced by the
 * socket address, so the client can't choose the IP the app sees.
 * @param {{ clientHeader: string | undefined; socketAddress: string | undefined; trustProxy: boolean }} input
 * @returns {string | undefined}
 */
export function forwardedForToPass({ clientHeader, socketAddress, trustProxy }) {
  if (trustProxy) return clientHeader;
  return (socketAddress && normaliseIp(socketAddress)) || undefined;
}
