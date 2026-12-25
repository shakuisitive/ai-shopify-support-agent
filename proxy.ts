import { NextResponse, type NextRequest } from "next/server";
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from "./src/operators/sign-in-cookie";

/**
 * Sends visitors with no sign-in cookie to sign-in. This is only a shortcut: it never opens the
 * database and never decides access. Every page still calls requireOperator().
 */
export function proxy(request: NextRequest) {
  if (request.cookies.has(SIGN_IN_COOKIE)) return NextResponse.next();
  const signIn = new URL(SIGN_IN_PATH, request.url);
  const asked = request.nextUrl.pathname + request.nextUrl.search;
  if (asked !== "/") signIn.searchParams.set("next", asked);
  return NextResponse.redirect(signIn);
}

export const config = {
  // Everything except static assets, the sign-in page and the health check.
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico$|sign-in(?:/|$)|api/health(?:/|$)).*)"],
};
