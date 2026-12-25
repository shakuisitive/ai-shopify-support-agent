import { describe, expect, it } from "vitest";
import { sameItems } from "./action-text";

describe("sameItems", () => {
  it("ignores order", () => {
    expect(sameItems(["a", "b"], ["b", "a"])).toBe(true);
  });

  it("counts repeats, so one of each is not the same as two of one", () => {
    expect(sameItems(["a", "b"], ["a", "a"])).toBe(false);
    expect(sameItems(["a", "a"], ["a", "b"])).toBe(false);
    expect(sameItems(["a", "a", "b"], ["a", "b", "a"])).toBe(true);
  });

  it("differs on length", () => {
    expect(sameItems(["a"], ["a", "a"])).toBe(false);
  });
});
