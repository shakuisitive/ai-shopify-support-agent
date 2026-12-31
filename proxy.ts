import { NextResponse, type NextRequest } from "next/server";
import { signInPathFor } from "./src/operators/return-path";
import { REQUESTED_PATH_HEADER, SIGN_IN_COOKIE } from "./src/operators/sign-in-cookie";

/**
 * Sends visitors with no sign-in cookie to sign-in. This is only a shortcut: it never opens the
 * database and never decides access. Every page still calls requireOperator(), which reads the
 * asked-for path from the header set here when the cookie's sign-in session has ended.
 */
export function proxy(request: NextRequest) {
  const asked = request.nextUrl.pathname + request.nextUrl.search;
  if (!request.cookies.has(SIGN_IN_COOKIE)) {
    return NextResponse.redirect(new URL(signInPathFor(asked), request.url));
  }
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(REQUESTED_PATH_HEADER, asked);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

export const config = {
  // Everything except static assets, the app icon, the sign-in page and the health check.
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico$|icon\\.svg$|sign-in(?:/|$)|api/health(?:/|$)).*)"],
};
