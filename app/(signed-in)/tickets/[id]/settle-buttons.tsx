"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { settleUnknownAction, type SettleFormState } from "./settle-actions";

/**
 * It happened / It didn't happen for an Action whose outcome is unclear. Either answer only
 * records what the Operator found; nothing is sent or changed.
 */
export function SettleButtons({ actionId }: { actionId: string }) {
  const [state, action, pending] = useActionState<SettleFormState, FormData>(settleUnknownAction, { notice: null });
  return (
    <form action={action} className="mt-2">
      <input type="hidden" name="actionId" value={actionId} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" name="happened" value="yes" variant="outline" size="sm" disabled={pending}>
          It happened
        </Button>
        <Button type="submit" name="happened" value="no" variant="outline" size="sm" disabled={pending}>
          It didn&apos;t happen
        </Button>
        <span className="text-xs text-slate-500">Only records what you found; nothing is sent or changed.</span>
      </div>
      {state.notice ? (
        <p role="alert" className="mt-1.5 text-xs text-amber-800">
          {state.notice}
        </p>
      ) : null}
    </form>
  );
}
