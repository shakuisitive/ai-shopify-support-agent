"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { appDb } from "../../src/db/app-db";
import { requireOperator } from "../../src/operators/require-operator";
import { signOut } from "../../src/operators/sign-in";
import { SIGN_IN_COOKIE, SIGN_IN_PATH } from "../../src/operators/sign-in-cookie";

/** Ends this browser's sign-in session on the server, so the cookie is useless even if copied. */
export async function signOutAction(): Promise<void> {
  await requireOperator({ onSignedOut: "unauthorized" });
  const cookieStore = await cookies();
  const token = cookieStore.get(SIGN_IN_COOKIE)?.value;
  if (token) await signOut({ db: appDb(), token });
  cookieStore.delete(SIGN_IN_COOKIE);
  redirect(SIGN_IN_PATH);
}
