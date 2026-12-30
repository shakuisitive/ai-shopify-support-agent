"use client";

import { useEffect, useRef } from "react";
import { keyCommand, type CardKeys, type KeyCommand, type ListNeighbours } from "../../../src/approval/keyboard-keys";

/**
 * Listens for the workspace keys on the whole page and runs the command `keyCommand` picks from
 * `state`, which is read fresh on each press. A key that does something has its default stopped,
 * so the letter never lands in an editor it just opened.
 */
export function useKeyCommand(state: { card?: CardKeys | null; list?: ListNeighbours | null }, run: (command: KeyCommand) => void) {
  const latest = useRef({ state, run });
  useEffect(() => {
    latest.current = { state, run };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const command = keyCommand(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          repeat: event.repeat,
          focus: target && {
            tagName: target.tagName,
            type: target instanceof HTMLInputElement ? target.type : undefined,
            isContentEditable: target.isContentEditable,
          },
        },
        latest.current.state,
      );
      if (command === null) return;
      event.preventDefault();
      latest.current.run(command);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
}
