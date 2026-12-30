import type { BarMode } from "./decision-bar";

/** The parts of a keydown the keys look at, with the element that had focus. */
export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** True while a held key repeats. */
  repeat: boolean;
  focus: { tagName: string; type?: string; isContentEditable?: boolean } | null;
}

/** The waiting plan's decision bar, as the keys see it. */
export interface CardKeys {
  mode: BarMode;
  /** The approve button is disabled (Approve with edits before the reply really changed). */
  approveDisabled: boolean;
  /** The Run has a reply to edit. */
  hasReply: boolean;
  /** A decision is on its way to the server. */
  busy: boolean;
}

/** The Tickets before and after the open one in the current list, as links; null at an end. */
export interface ListNeighbours {
  previous: string | null;
  next: string | null;
}

export type KeyCommand = "approve" | "edit" | "reject" | { go: string };

/** Input types that take no typed text; with one of these focused the keys still work. */
const NOT_TYPED = new Set(["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image"]);

/** True when the focused element takes typed text, so a letter belongs to it and not to the keys. */
function takesTyping(focus: KeyPress["focus"]): boolean {
  if (!focus) return false;
  if (focus.isContentEditable) return true;
  const tag = focus.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return tag === "INPUT" && !NOT_TYPED.has((focus.type ?? "text").toLowerCase());
}

/**
 * What a key does on a Ticket page: A approves, E opens the reply editor and R opens the reject row
 * on a waiting plan (`card`); J and K open the next and previous Ticket of the current list
 * (`list`). Null for anything else: a key typed into a text field, pressed with Ctrl, Alt or Meta,
 * repeating while held, or with nothing to act on.
 */
export function keyCommand(press: KeyPress, state: { card?: CardKeys | null; list?: ListNeighbours | null }): KeyCommand | null {
  if (press.ctrlKey || press.altKey || press.metaKey || press.repeat || takesTyping(press.focus)) return null;
  const { card = null, list = null } = state;
  // The reject row keeps only its own buttons, so no key can reject without the reason step.
  const bar = card && !card.busy && card.mode !== "rejecting" ? card : null;
  switch (press.key.toLowerCase()) {
    case "a":
      return bar && !bar.approveDisabled ? "approve" : null;
    case "e":
      return bar && bar.hasReply && bar.mode === "idle" ? "edit" : null;
    case "r":
      return bar ? "reject" : null;
    case "j":
      return list?.next ? { go: list.next } : null;
    case "k":
      return list?.previous ? { go: list.previous } : null;
    default:
      return null;
  }
}
