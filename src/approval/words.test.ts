import { describe, expect, it } from "vitest";
import { ACTION_STATES, WITHDRAWAL_REASONS } from "../db/schema";
import { ACTION_STATE_TEXT, WITHDRAWAL_REASON_TEXT } from "./words";

describe("plain words for Operators", () => {
  it("names every Action state, and nothing else", () => {
    expect(Object.keys(ACTION_STATE_TEXT).sort()).toEqual([...ACTION_STATES].sort());
    expect(ACTION_STATE_TEXT.unknown).toBe("Not sure it happened");
  });

  it("names every reason an Action is withdrawn, and nothing else", () => {
    expect(Object.keys(WITHDRAWAL_REASON_TEXT).sort()).toEqual([...WITHDRAWAL_REASONS].sort());
    expect(WITHDRAWAL_REASON_TEXT.operator_reply).toBe("Someone replied from Gmail");
  });

  it("gives no two values the same words", () => {
    for (const words of [ACTION_STATE_TEXT, WITHDRAWAL_REASON_TEXT]) {
      const texts = Object.values(words);
      expect(new Set(texts).size).toBe(texts.length);
    }
  });
});
