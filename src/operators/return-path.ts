// Imports only the import-free cookie module, so the Proxy can use this without pulling in the database.
import { SIGN_IN_PATH } from "./sign-in-cookie";

/** Where an Operator lands after signing in when no return page was given. */
export const HOME_PATH = "/";

const PLACEHOLDER_ORIGIN = "http://return-path.invalid";

/**
 * The page to send an Operator to after signing in: the given path when it stays on this site,
 * otherwise home. Only a path starting with a single slash passes. A second slash or a backslash
 * (which browsers read as a slash) would make it another host, and browsers silently drop tabs and
 * newlines, so "/\t/evil.example" would become "//evil.example". Those are all refused.
 */
export function safeReturnPath(raw: string): string {
  if (!raw.startsWith("/") || raw.startsWith("//")) return HOME_PATH;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return HOME_PATH;
  if (new URL(raw, PLACEHOLDER_ORIGIN).origin !== PLACEHOLDER_ORIGIN) return HOME_PATH;
  return raw;
}

/**
 * The sign-in page, carrying the asked-for path as `next` so the Operator lands back there after
 * signing in. Home, and anything safeReturnPath would refuse, get no `next`.
 */
export function signInPathFor(asked: string): string {
  const next = safeReturnPath(asked);
  return next === HOME_PATH ? SIGN_IN_PATH : `${SIGN_IN_PATH}?${new URLSearchParams({ next })}`;
}
