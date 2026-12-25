import { cookies, headers } from "next/headers";
import { redirect, unauthorized } from "next/navigation";
import { cache } from "react";
import { appDb } from "../db/app-db";
import { appSignInSessionLifetimes } from "./app-sign-in-lifetimes";
import { signInPathFor } from "./return-path";
import { findSignedInOperator, type SignedInLookup } from "./sign-in";
import { REQUESTED_PATH_HEADER, SIGN_IN_COOKIE } from "./sign-in-cookie";

/**
 * Who is signed in, by checking the cookie's token against the sign-in sessions table, or null.
 * Memoised, so a layout and a page share one lookup. Only the sign-in page should call this
 * directly. Every other page calls requireOperator().
 */
export const currentOperator = cache(async (): Promise<SignedInLookup | null> => {
  const token = (await cookies()).get(SIGN_IN_COOKIE)?.value;
  if (!token) return null;
  return findSignedInOperator({ db: appDb(), token, now: new Date(), lifetimes: appSignInSessionLifetimes() });
});

/**
 * The one guard. A page calls requireOperator() and is sent to sign-in, with the asked-for path
 * as the return page, when no one is signed in (the cookie may be there with its sign-in session
 * expired or ended). Route handlers and server actions call
 * requireOperator({ onSignedOut: "unauthorized" }) and are refused with a 401 instead, so nothing
 * acts on a signed-out request and an API caller gets a status rather than a sign-in page.
 */
export async function requireOperator(
  options: { onSignedOut: "redirect" | "unauthorized" } = { onSignedOut: "redirect" },
): Promise<SignedInLookup> {
  const found = await currentOperator();
  if (found) return found;
  if (options.onSignedOut === "unauthorized") unauthorized();
  // The Proxy sets this on every request it passes, replacing anything the browser sent, and
  // signInPathFor drops it unless it's a path on this site.
  redirect(signInPathFor((await headers()).get(REQUESTED_PATH_HEADER) ?? ""));
}
