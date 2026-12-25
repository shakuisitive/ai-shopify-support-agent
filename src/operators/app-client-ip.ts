import { loadEnv } from "../config/env";
import { clientIp } from "./client-ip";

let trustProxy: boolean | undefined;

/**
 * The client IP for a request to the web app, from its headers and the `TRUST_PROXY` setting
 * (read from env once per server process).
 *
 * Next.js hands server code no socket address, so the web server is started with a hook
 * (src/server/forwarded-for-hook.mjs) that sets X-Forwarded-For on every request before Next.js
 * sees it: the socket address when the proxy isn't trusted, or the header as the proxy sent it
 * when it is.
 */
export function appClientIp(headers: Headers): string {
  if (trustProxy === undefined) trustProxy = loadEnv().TRUST_PROXY;
  return clientIp({ forwardedFor: headers.get("x-forwarded-for"), trustProxy });
}
