"use client";

import { cn } from "cn";
import { useState } from "react";
import type { MessageDirection } from "../../../../src/db/schema";

export interface BubbleMessage {
  direction: MessageDirection;
  sender: string;
  /** Already in the store's time zone. */
  time: string;
  newContent: string;
  fullText: string;
  attachmentCount: number;
  /** "Cut at 8,000 characters" when the new content was cut at the body cap, else null. */
  cutNote: string | null;
}

/**
 * One Message: customer mail on the left in a grey bubble with an initials avatar, store mail on
 * the right in an indigo bubble. It shows the new content, with a toggle for the full email when
 * the full email holds more (quoted history, or the part past the cut).
 */
export function MessageBubble({ message }: { message: BubbleMessage }) {
  const [showFull, setShowFull] = useState(false);
  const fromCustomer = message.direction === "inbound";
  const hasMore = message.fullText.trim() !== message.newContent.trim();
  const notes = [attachmentNote(message.attachmentCount), message.cutNote].filter((note) => note !== null);

  return (
    <li className={cn("flex gap-3", fromCustomer ? "justify-start" : "justify-end")}>
      {fromCustomer ? (
        <span
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700"
        >
          {initials(message.sender)}
        </span>
      ) : null}
      <div
        className={cn(
          "max-w-[85%] min-w-0 rounded-2xl px-4 py-2.5",
          fromCustomer ? "rounded-tl-sm bg-slate-100" : "rounded-tr-sm bg-indigo-50",
        )}
      >
        <div className="mb-0.5 text-[11px] text-slate-500">
          {message.sender} · {message.time}
        </div>
        <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
          {showFull ? message.fullText : message.newContent}
        </p>
        {notes.length > 0 || hasMore ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
            {notes.map((note) => (
              <span key={note}>{note}</span>
            ))}
            {hasMore ? (
              <button
                type="button"
                aria-expanded={showFull}
                onClick={() => setShowFull((shown) => !shown)}
                className="cursor-pointer font-medium text-indigo-700 hover:underline"
              >
                {showFull ? "Show new content only" : "Show full email"}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

function attachmentNote(count: number): string | null {
  if (count <= 0) return null;
  return `${count} ${count === 1 ? "attachment" : "attachments"} (not opened)`;
}

/** Up to two initials from a display name, or the first letter of an address. */
function initials(sender: string): string {
  const words = sender.split(/[\s@.]+/).filter(Boolean);
  const letters = (words.length > 1 && !sender.includes("@") ? words.slice(0, 2) : words.slice(0, 1)).map((w) => w[0]);
  return letters.join("").toUpperCase() || "?";
}
