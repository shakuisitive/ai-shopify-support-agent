"use client";

import { cn } from "cn";
import { EDITED_REPLY_MAX_CHARS } from "../../../../src/approval/reply-edit";
import { useDecision } from "./decision-context";

/** Puts the cursor in the editor when it opens, without scrolling the page. */
const focusOnOpen = (box: HTMLTextAreaElement | null) => box?.focus({ preventScroll: true });

/** The reply's text style, shared by the read-only text and the editor so opening it moves nothing. */
export const REPLY_TEXT = "text-sm leading-relaxed break-words whitespace-pre-wrap text-slate-800";

/**
 * The waiting plan's reply, edited in place. The read-only text stays in the layout (invisible while
 * editing, mirroring the typed text) and the editor sits over it in the same grid cell, with the
 * same font, size and line height and an outline that takes no space. So the box opens exactly
 * where the text was and grows only as the Operator types.
 */
export function ReplyBox({ firstName, draft }: { firstName: string; draft: string }) {
  const { mode, edited, setEdited } = useDecision();
  const editing = mode === "editing";
  return (
    <>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Reply to {firstName}</h2>
        <span className={cn("text-xs font-medium text-indigo-700", !editing && "invisible")} aria-hidden={!editing}>
          Editing · original kept
        </span>
      </div>
      <div className="grid">
        {/* A trailing space keeps a final empty line counted in the mirror's height. */}
        <p className={cn(REPLY_TEXT, "col-start-1 row-start-1", editing && "invisible")} aria-hidden={editing}>
          {editing ? `${edited} ` : draft}
        </p>
        {editing ? (
          <textarea
            ref={focusOnOpen}
            // One row, so the box's own height never exceeds the mirrored text it sits over.
            rows={1}
            value={edited}
            onChange={(e) => setEdited(e.target.value)}
            maxLength={EDITED_REPLY_MAX_CHARS}
            aria-label={`Reply to ${firstName}, editing`}
            className={cn(
              REPLY_TEXT,
              "col-start-1 row-start-1 m-0 block size-full resize-none overflow-hidden border-0 bg-transparent p-0 outline-2 outline-offset-4 outline-indigo-300 outline-solid rounded-[2px]",
            )}
          />
        ) : null}
      </div>
    </>
  );
}
