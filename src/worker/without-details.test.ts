import { describe, expect, it } from "vitest";
import { withoutDetails } from "./without-details";

describe("withoutDetails", () => {
  it("fails with a bare error and logs only the error's class", async () => {
    const logged: string[] = [];
    const failing = withoutDetails("inbox sync", (line) => logged.push(line), async () => {
      throw new TypeError("could not read grace@demo-store.test");
    });

    await expect(failing).rejects.toThrow(/^inbox sync failed$/);
    expect(logged).toEqual(["inbox sync: failed (TypeError)"]);
  });

  it("logs nothing when the work succeeds", async () => {
    const logged: string[] = [];
    await withoutDetails("sweep", (line) => logged.push(line), async () => undefined);
    expect(logged).toEqual([]);
  });
});
