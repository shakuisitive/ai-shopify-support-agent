"use client";

import { useActionState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { signInAction, type SignInFormState } from "./actions";

const initialState: SignInFormState = { failed: false, email: "" };

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signInAction, initialState);
  const failedFieldClass = cn(state.failed && "border-red-300");

  return (
    <>
      {state.failed ? (
        <div role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          That email and password don&apos;t match. Check both and try again.
        </div>
      ) : null}

      {/* After each attempt React resets the form: the email comes back from state, the password stays empty. */}
      <form action={action} className="mt-5 space-y-4">
        <input type="hidden" name="next" value={next} />
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Email</span>
          <Input
            name="email"
            type="email"
            autoComplete="username"
            defaultValue={state.email}
            className={cn("h-10", failedFieldClass)}
            required
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Password</span>
          <Input
            name="password"
            type="password"
            autoComplete="current-password"
            className={cn("h-10", failedFieldClass)}
            required
          />
        </label>
        <Button type="submit" size="lg" className="w-full" disabled={pending}>
          Sign in
        </Button>
      </form>
    </>
  );
}
