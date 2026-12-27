import { describe, expect, it } from "vitest";
import { errorName } from "./error-name";

class StoreDown extends Error {
  override name = "StoreDown";
}

describe("errorName", () => {
  it("names an error's class and never its message", () => {
    expect(errorName(new StoreDown("grace@demo-store.test could not be read"))).toBe("StoreDown");
    expect(errorName(new TypeError("token sk-secret"))).toBe("TypeError");
  });

  it("names a thrown object's constructor, or its type for anything else", () => {
    expect(errorName(new (class QueryFailed {})())).toBe("QueryFailed");
    expect(errorName(Object.create(null))).toBe("object");
    expect(errorName("grace@demo-store.test")).toBe("string");
    expect(errorName(undefined)).toBe("undefined");
  });
});
