"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { REPLY_TEXT } from "./reply-box";

/** The agent's draft on a handed-over Ticket, hidden until asked for and marked "not sent" when shown. */
export function SuggestedReply({ text }: { text: string }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-slate-600">The agent drafted a reply. It was not sent.</p>
        {shown ? (
          <button type="button" className="text-xs text-slate-500 underline-offset-2 hover:underline" onClick={() => setShown(false)}>
            Hide
          </button>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={() => setShown(true)}>
            Show suggestion
          </Button>
        )}
      </div>
      {shown ? (
        <div className="mt-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3">
          <span className="mb-1.5 inline-block rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">not sent</span>
          <p className={REPLY_TEXT}>{text}</p>
        </div>
      ) : null}
    </>
  );
}
