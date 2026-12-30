import { describe, expect, it } from "vitest";
import { keyCommand, type CardKeys, type KeyPress } from "./keyboard-keys";

const PRESS: KeyPress = { key: "a", ctrlKey: false, altKey: false, metaKey: false, repeat: false, focus: { tagName: "BODY" } };
const CARD: CardKeys = { mode: "idle", approveDisabled: false, hasReply: true, busy: false };

const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({ ...PRESS, key, ...extra });

describe("keyCommand on a waiting plan", () => {
  it("approves on A", () => {
    expect(keyCommand(press("a"), { card: CARD })).toBe("approve");
  });
});

describe("keyCommand leaves typing alone", () => {
  it.each([
    ["a text input", { tagName: "INPUT", type: "text" }],
    ["a search input", { tagName: "INPUT", type: "search" }],
    ["an input with no type", { tagName: "INPUT" }],
    ["a textarea", { tagName: "TEXTAREA" }],
    ["a select", { tagName: "SELECT" }],
    ["a contenteditable element", { tagName: "DIV", isContentEditable: true }],
  ])("ignores every key while %s has focus", (_, focus) => {
    for (const key of ["a", "e", "r", "j", "k"]) {
      expect(keyCommand(press(key, { focus }), { card: CARD, list: { previous: "/p", next: "/n" } })).toBeNull();
    }
  });

  it("still reads keys while a button, link or reason pill has focus", () => {
    expect(keyCommand(press("a", { focus: { tagName: "BUTTON" } }), { card: CARD })).toBe("approve");
    expect(keyCommand(press("j", { focus: { tagName: "A" } }), { card: null, list: { previous: null, next: "/n" } })).toEqual({ go: "/n" });
    expect(keyCommand(press("k", { focus: { tagName: "INPUT", type: "radio" } }), { card: null, list: { previous: "/p", next: null } })).toEqual({ go: "/p" });
  });

  it.each(["ctrlKey", "altKey", "metaKey"] as const)("ignores a key pressed with %s held", (modifier) => {
    expect(keyCommand(press("a", { [modifier]: true }), { card: CARD })).toBeNull();
    expect(keyCommand(press("j", { [modifier]: true }), { card: null, list: { previous: null, next: "/n" } })).toBeNull();
  });

  it("acts once for a held key, never on its repeats", () => {
    expect(keyCommand(press("a", { repeat: true }), { card: CARD })).toBeNull();
    expect(keyCommand(press("j", { repeat: true }), { card: null, list: { previous: null, next: "/n" } })).toBeNull();
  });

  it("reads capitals the same, so Caps Lock or Shift doesn't stop the keys", () => {
    expect(keyCommand(press("A"), { card: CARD })).toBe("approve");
    expect(keyCommand(press("J"), { card: null, list: { previous: null, next: "/n" } })).toEqual({ go: "/n" });
  });
});

describe("keyCommand on the decision bar", () => {
  it("does nothing on A, E or R for a Ticket with no pending decision", () => {
    for (const key of ["a", "e", "r"]) expect(keyCommand(press(key), { card: null })).toBeNull();
  });

  it("approves the edited reply on A once Approve with edits is enabled, and does nothing while it is disabled", () => {
    expect(keyCommand(press("a"), { card: { ...CARD, mode: "editing", approveDisabled: false } })).toBe("approve");
    expect(keyCommand(press("a"), { card: { ...CARD, mode: "editing", approveDisabled: true } })).toBeNull();
  });

  it("does nothing on A while a decision is already on its way", () => {
    expect(keyCommand(press("a"), { card: { ...CARD, busy: true } })).toBeNull();
  });

  it("opens the reply editor on E, and does nothing when there is no reply or the editor is already open", () => {
    expect(keyCommand(press("e"), { card: CARD })).toBe("edit");
    expect(keyCommand(press("e"), { card: { ...CARD, hasReply: false } })).toBeNull();
    expect(keyCommand(press("e"), { card: { ...CARD, mode: "editing" } })).toBeNull();
  });

  it("opens the reject row on R, from the bar or the editor", () => {
    expect(keyCommand(press("r"), { card: CARD })).toBe("reject");
    expect(keyCommand(press("r"), { card: { ...CARD, mode: "editing" } })).toBe("reject");
  });

  it("leaves the reject row to its own buttons: A, E and R do nothing there, so a key never rejects without a reason", () => {
    const rejecting: CardKeys = { ...CARD, mode: "rejecting" };
    for (const key of ["a", "e", "r"]) expect(keyCommand(press(key), { card: rejecting })).toBeNull();
  });

  it("does nothing on E or R while a decision is on its way", () => {
    for (const key of ["e", "r"]) expect(keyCommand(press(key), { card: { ...CARD, busy: true } })).toBeNull();
  });
});

describe("keyCommand in the list", () => {
  it("opens the next Ticket on J and the previous one on K", () => {
    const list = { previous: "/tickets/1?queue=all", next: "/tickets/3?queue=all" };
    expect(keyCommand(press("j"), { list })).toEqual({ go: "/tickets/3?queue=all" });
    expect(keyCommand(press("k"), { list })).toEqual({ go: "/tickets/1?queue=all" });
  });

  it("does nothing past either end of the list, or with no list", () => {
    expect(keyCommand(press("j"), { list: { previous: "/p", next: null } })).toBeNull();
    expect(keyCommand(press("k"), { list: { previous: null, next: "/n" } })).toBeNull();
    expect(keyCommand(press("j"), { list: null })).toBeNull();
  });

  it("ignores other letters", () => {
    expect(keyCommand(press("x"), { card: CARD, list: { previous: "/p", next: "/n" } })).toBeNull();
  });
});
