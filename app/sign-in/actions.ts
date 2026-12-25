"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { appDb } from "../../src/db/app-db";
import { appClientIp } from "../../src/operators/app-client-ip";
import { appSignInSessionLifetimes } from "../../src/operators/app-sign-in-lifetimes";
import { safeReturnPath } from "../../src/operators/return-path";
import { signIn, signInCookieMaxAgeSeconds } from "../../src/operators/sign-in";
import { SIGN_IN_COOKIE, signInCookieOptions } from "../../src/operators/sign-in-cookie";

/** What the form shows after a failed attempt. There is one failure, never a reason. */
export type SignInFormState = { failed: boolean; email: string };

export async function signInAction(_previous: SignInFormState, form: FormData): Promise<SignInFormState> {
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const lifetimes = appSignInSessionLifetimes();
  const ip = appClientIp(await headers());
  // A limited attempt fails exactly like wrong details: same state, same message, same markup.
  const result = await signIn({ db: appDb(), email, password, ip, now: new Date(), lifetimes });
  if (!result.ok) return { failed: true, email };

  (await cookies()).set(
    SIGN_IN_COOKIE,
    result.token,
    signInCookieOptions({
      maxAgeSeconds: signInCookieMaxAgeSeconds(lifetimes),
      production: process.env.NODE_ENV === "production",
    }),
  );
  redirect(safeReturnPath(String(form.get("next") ?? "")));
}
