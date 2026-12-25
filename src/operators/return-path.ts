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
