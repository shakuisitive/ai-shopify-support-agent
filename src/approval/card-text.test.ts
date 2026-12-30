import { describe, expect, it } from "vitest";
import { planHeading } from "./card-text";

describe("planHeading", () => {
  it("asks for approval while the plan waits for a decision", () => {
    expect(planHeading({ approvable: true })).toBe("If you approve, we will");
  });

  it("says what the agent planned once approving is no longer possible: approved, rejected, retried or handed back", () => {
    expect(planHeading({ approvable: false })).toBe("The agent planned");
  });
});
