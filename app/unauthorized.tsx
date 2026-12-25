import Link from "next/link";
import { SIGN_IN_PATH } from "../src/operators/sign-in-cookie";

/** Shown when a form is submitted after the Operator's sign-in session has ended. Nothing was done. */
export default function Unauthorized() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-6">
      <div className="max-w-sm text-center text-sm text-slate-600">
        <p>Your sign-in has ended, so nothing was changed.</p>
        <Link href={SIGN_IN_PATH} className="mt-3 inline-block font-medium text-slate-900 underline">
          Sign in again
        </Link>
      </div>
    </div>
  );
}
