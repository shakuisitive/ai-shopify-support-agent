import type { Metadata } from "next";
import { Card } from "@/components/ui/card";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Support inbox" };

export default function SignInPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2 text-lg font-semibold">
          <span className="flex size-8 items-center justify-center rounded-lg bg-slate-900 text-white">S</span>
          Support inbox
        </div>
        <Card className="gap-0 p-6">
          <h1 className="text-xl font-semibold">Sign in</h1>
          <p className="mt-1 text-sm text-slate-500">
            For store staff. Ask the person who set up the app for an account.
          </p>
          <SignInForm />
          <p className="mt-4 text-center text-xs text-slate-400">
            Forgot your password? Ask the person who set up the app to reset it.
          </p>
        </Card>
      </div>
    </div>
  );
}
