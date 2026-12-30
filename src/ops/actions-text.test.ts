import { describe, expect, it } from "vitest";
import { actionsBlock } from "./actions-text";
import type { Actions } from "./figures";

const actions = (over: Partial<Actions> = {}): Actions => ({
  byState: { succeeded: 0, failed: 0, unknown: 0, rejected: 0, superseded: 0, stale: 0, in_progress: 0 },
  approvedRuns: 0,
  editedRuns: 0,
  ...over,
});

describe("actionsBlock", () => {
  it("lists every end state in the Action state words, then in progress, with the total they add up to", () => {
    const block = actionsBlock(
      actions({ byState: { succeeded: 1200, failed: 2, unknown: 1, rejected: 3, superseded: 4, stale: 5, in_progress: 6 } }),
    );

    expect(block.rows).toEqual([
      { row: "succeeded", label: "Done", count: "1,200" },
      { row: "failed", label: "Didn't go through", count: "2" },
      { row: "unknown", label: "Not sure it happened", count: "1" },
      { row: "rejected", label: "Rejected", count: "3" },
      { row: "superseded", label: "Withdrawn", count: "4" },
      { row: "stale", label: "Withdrawn, out of date", count: "5" },
      { row: "in_progress", label: "In progress", count: "6" },
    ]);
    expect(block.total).toBe("1,221 Actions");
  });

  it("names one Action in the singular", () => {
    expect(actionsBlock(actions({ byState: { ...actions().byState, failed: 1 } })).total).toBe("1 Action");
  });

  it("gives the edit rate as edited of approved Runs with its share", () => {
    expect(actionsBlock(actions({ approvedRuns: 3, editedRuns: 1 })).editRate).toBe("1 of 3 approved Runs (33%)");
    expect(actionsBlock(actions({ approvedRuns: 1, editedRuns: 0 })).editRate).toBe("0 of 1 approved Run (0%)");
  });

  it("says there were no approved Runs rather than showing a share of nothing", () => {
    expect(actionsBlock(actions()).editRate).toBe("no approved Runs");
  });
});
