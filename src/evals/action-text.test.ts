import { describe, expect, it } from "vitest";
import { sameSet } from "./action-text";

describe("sameSet", () => {
  it("ignores order", () => {
    expect(sameSet(["a", "b"], ["b", "a"])).toBe(true);
  });

  it("counts repeats, so one of each is not the same as two of one", () => {
    expect(sameSet(["a", "b"], ["a", "a"])).toBe(false);
    expect(sameSet(["a", "a"], ["a", "b"])).toBe(false);
    expect(sameSet(["a", "a", "b"], ["a", "b", "a"])).toBe(true);
  });

  it("differs on length", () => {
    expect(sameSet(["a"], ["a", "a"])).toBe(false);
  });
});
