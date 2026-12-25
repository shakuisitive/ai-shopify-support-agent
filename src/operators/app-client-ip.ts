import { loadEnv } from "../config/env";
import { clientIp } from "./client-ip";

let trustProxy: boolean | undefined;

/**
 * The client IP for a request to the web app, from its headers and the `TRUST_PROXY` setting
 * (read from env once per server process).
 *
 * Next.js hands server code no socket address. Its server writes the socket address into
 * X-Forwarded-For only when the request arrived without that header, so the header's whole value
 * stands in for the socket IP. Without a trusted proxy, a client that sends its own header
 * chooses which counter its failures land in: it can dodge the limits, or spend another IP's.
 * Deploy behind a reverse proxy that appends the header and set `TRUST_PROXY=true`.
 */
export function appClientIp(headers: Headers): string {
  trustProxy ??= loadEnv().TRUST_PROXY;
  const forwardedFor = headers.get("x-forwarded-for");
  return clientIp({ socketIp: forwardedFor?.trim() || "unknown", forwardedFor, trustProxy });
}
