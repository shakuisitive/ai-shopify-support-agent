"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { appDb } from "../../src/db/app-db";
import { appSignInSessionLifetimes } from "../../src/operators/app-sign-in-lifetimes";
import { signIn, signInCookieMaxAgeSeconds } from "../../src/operators/sign-in";
import { SIGN_IN_COOKIE, signInCookieOptions } from "../../src/operators/sign-in-cookie";

/** What the form shows after a failed attempt. There is one failure, never a reason. */
export type SignInFormState = { failed: boolean; email: string };

export async function signInAction(_previous: SignInFormState, form: FormData): Promise<SignInFormState> {
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  // The client IP isn't read yet: nothing in sign-in uses it. X-Forwarded-For can be faked by the
  // client, so it must not be trusted unless the app sits behind a proxy that appends it.
  const lifetimes = appSignInSessionLifetimes();
  const result = await signIn({ db: appDb(), email, password, ip: "unknown", now: new Date(), lifetimes });
  if (!result.ok) return { failed: true, email };

  (await cookies()).set(
    SIGN_IN_COOKIE,
    result.token,
    signInCookieOptions({
      maxAgeSeconds: signInCookieMaxAgeSeconds(lifetimes),
      production: process.env.NODE_ENV === "production",
    }),
  );
  redirect("/");
}
