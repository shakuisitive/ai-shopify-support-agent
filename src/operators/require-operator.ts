import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { appDb } from "../db/app-db";
import { appSignInSessionLifetimes } from "./app-sign-in-lifetimes";
import { findSignedInOperator, type SignedInLookup } from "./sign-in";
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from "./sign-in-cookie";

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

/** The one guard every page calls. Sends the page to sign-in when no one is signed in. */
export async function requireOperator(): Promise<SignedInLookup> {
  const found = await currentOperator();
  if (!found) redirect(SIGN_IN_PATH);
  return found;
}
