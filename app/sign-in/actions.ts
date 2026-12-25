"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { appDb } from "../../src/db/app-db";
import { SIGN_IN_SESSION_LIFETIME_MS, signIn } from "../../src/operators/sign-in";
import { SIGN_IN_COOKIE, signInCookieOptions } from "../../src/operators/sign-in-cookie";

/** What the form shows after a failed attempt. There is one failure, never a reason. */
export type SignInFormState = { failed: boolean; email: string };

export async function signInAction(_previous: SignInFormState, form: FormData): Promise<SignInFormState> {
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const forwardedFor = (await headers()).get("x-forwarded-for");
  const ip = forwardedFor?.split(",").at(-1)?.trim() || "unknown";

  const result = await signIn({ db: appDb(), email, password, ip, now: new Date() });
  if (!result.ok) return { failed: true, email };

  (await cookies()).set(
    SIGN_IN_COOKIE,
    result.token,
    signInCookieOptions({
      maxAgeSeconds: SIGN_IN_SESSION_LIFETIME_MS / 1000,
      production: process.env.NODE_ENV === "production",
    }),
  );
  redirect("/");
}
