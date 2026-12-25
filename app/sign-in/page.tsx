import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Card } from "@/components/ui/card";
import { appDb } from "../../src/db/app-db";
import { operatorCount } from "../../src/operators/operators";
import { currentOperator } from "../../src/operators/require-operator";
import { HOME_PATH } from "../../src/operators/return-path";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Support inbox" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  if (await currentOperator()) redirect(HOME_PATH);
  const freshInstall = (await operatorCount({ db: appDb() })) === 0;
  // Passed back untouched. The action checks it with safeReturnPath before redirecting.
  const next = (await searchParams).next;

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-lg font-semibold">
          <span className="flex size-8 items-center justify-center rounded-lg bg-slate-900 text-white">S</span>
          Support inbox
        </div>
        <Card className="gap-0 p-6">
          <h1 className="text-xl font-semibold">Sign in</h1>
          {/* On a fresh install only the create-command message shows. */}
          {freshInstall ? null : (
            <p className="mt-1 text-sm text-slate-500">
              For store staff. Ask the person who set up the app for an account.
            </p>
          )}
          {freshInstall ? (
            <p className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
              No Operators yet. Run{" "}
              <code className="font-mono text-xs text-slate-900">npm run operator -- create &lt;email&gt; &lt;name&gt;</code>{" "}
              on the server to add the first one.
            </p>
          ) : (
            <SignInForm next={typeof next === "string" ? next : ""} />
          )}
          {freshInstall ? null : (
            <p className="mt-4 text-center text-xs text-slate-400">
              Forgot your password? Ask the person who set up the app to reset it.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
