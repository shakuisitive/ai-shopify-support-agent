"use client";

import { useRouter } from "next/navigation";
import type { ListKeys as Neighbours } from "../../../src/approval/keyboard-keys";
import { useKeyCommand } from "./use-key-command";

const HINTS: readonly [keys: string[], words: string][] = [
  [["J", "K"], "next / previous"],
  [["A"], "approve"],
  [["E"], "edit"],
  [["R"], "reject"],
];

/**
 * J and K open the next and previous Ticket of the list as shown, and a quiet line at the foot of
 * the list names the keys.
 */
export function ListKeys({ previous, next }: Neighbours) {
  const router = useRouter();
  useKeyCommand({ list: { previous, next } }, (command) => {
    if (typeof command === "object") router.push(command.go);
  });
  return (
    <p className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-200 px-4 py-2 text-[11px] text-slate-400">
      {HINTS.map(([keys, words]) => (
        <span key={words} className="flex items-center gap-1">
          {keys.map((key) => (
            <kbd key={key} className="rounded border border-slate-300 bg-white px-1 font-sans text-[10px] leading-4 text-slate-500">
              {key}
            </kbd>
          ))}
          {words}
        </span>
      ))}
    </p>
  );
}
