// No imports on purpose: the Proxy reads the cookie name, the sign-in path and the requested-path
// header from here, and it must never pull in the database.

/** The cookie that carries the raw sign-in session token. Only its SHA-256 is stored. */
export const SIGN_IN_COOKIE = "sign_in_session";

export const SIGN_IN_PATH = "/sign-in";

/** Max-Age matches the sign-in session's absolute lifetime. */
export function signInCookieOptions(input: { maxAgeSeconds: number; production: boolean }) {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: input.production,
    maxAge: input.maxAgeSeconds,
  } as const;
}

/**
 * The path and query a request asked for, set by the Proxy so a page's guard can send an Operator
 * whose sign-in session has ended to sign-in with the right return page.
 */
export const REQUESTED_PATH_HEADER = "x-requested-path";
