import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { appDb } from "../db/app-db";
import { appSignInSessionLifetimes } from "./app-sign-in-lifetimes";
import { findSignedInOperator, type SignedInLookup } from "./sign-in";
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from "./sign-in-cookie";

/**
 * The one check of who is signed in: the cookie's token against the sign-in sessions table.
 * Sends a page to sign-in when no one is. Memoised, so a layout and a page share one lookup.
 */
export const requireOperator = cache(async (): Promise<SignedInLookup> => {
  const token = (await cookies()).get(SIGN_IN_COOKIE)?.value;
  const found = token
    ? await findSignedInOperator({ db: appDb(), token, now: new Date(), lifetimes: appSignInSessionLifetimes() })
    : null;
  if (!found) redirect(SIGN_IN_PATH);
  return found;
});
