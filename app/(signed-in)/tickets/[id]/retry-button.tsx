"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { retrySendAction, type RetryFormState } from "./retry-actions";

/**
 * Retry send for a reply that didn't go through: the same approved text goes out again as a new
 * send. Disabled, with the note saying why, while it can't be pressed (the Inbox is disconnected).
 */
export function RetryButton({ actionId, disabledNote }: { actionId: string; disabledNote: string | null }) {
  const [state, action, pending] = useActionState<RetryFormState, FormData>(retrySendAction, { notice: null });
  return (
    <form action={action} className="mt-2">
      <input type="hidden" name="actionId" value={actionId} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending || disabledNote !== null}>
          {pending ? "Retrying…" : "Retry send"}
        </Button>
        <span className="text-xs text-slate-500">{disabledNote ?? "Sends the same reply again; nothing on the order runs again."}</span>
      </div>
      {state.notice ? (
        <p role="alert" className="mt-1.5 text-xs text-amber-800">
          {state.notice}
        </p>
      ) : null}
    </form>
  );
}
