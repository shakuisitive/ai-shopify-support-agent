import { describe, expect, it } from "vitest";
import type { ResolutionRow } from "./figures";
import { resolutionBlock } from "./resolution-text";

const counts = (over: Partial<Record<ResolutionRow, number>> = {}): Record<ResolutionRow, number> => ({
  auto_resolved: 0,
  approved: 0,
  edited: 0,
  operator_handled: 0,
  still_open: 0,
  no_resolution: 0,
  ...over,
});

describe("resolutionBlock", () => {
  it("lists the four Resolutions and Still open, each with its count and its share of every Ticket in", () => {
    const block = resolutionBlock(counts({ auto_resolved: 4, approved: 2, edited: 1, operator_handled: 2, still_open: 1 }));

    expect(block.rows).toEqual([
      { row: "auto_resolved", label: "Auto-resolved", count: 4, percent: "40%" },
      { row: "approved", label: "Approved", count: 2, percent: "20%" },
      { row: "edited", label: "Edited", count: 1, percent: "10%" },
      { row: "operator_handled", label: "Operator-handled", count: 2, percent: "20%" },
      { row: "still_open", label: "Still open", count: 1, percent: "10%" },
    ]);
  });

  it("adds a No Resolution row last when some answered or closed Ticket has none", () => {
    const block = resolutionBlock(counts({ auto_resolved: 3, no_resolution: 1 }));

    expect(block.rows.at(-1)).toEqual({ row: "no_resolution", label: "No Resolution", count: 1, percent: "25%" });
    expect(block.rows.reduce((sum, r) => sum + r.count, 0)).toBe(4);
  });

  it("states the auto-resolve share with the Tickets still open, and the share handed off to a person", () => {
    const block = resolutionBlock(counts({ auto_resolved: 4, approved: 2, edited: 1, operator_handled: 2, still_open: 1 }));

    expect(block.autoResolved).toEqual({ count: 4, percent: "40%" });
    expect(block.stillOpen).toBe(1);
    expect(block.handedOff).toEqual({ count: 5, percent: "50%" });
  });

  it("writes the counts beside the headline shares with thousands separators, as the page and the copied report print them", () => {
    const block = resolutionBlock(counts({ auto_resolved: 1200, approved: 1500, still_open: 2300 }));

    expect(block.autoResolvedNote).toBe("(1,200) · 2,300 still open");
    expect(block.handedOffNote).toBe("(1,500)");
  });

  it("shows a dash for every share when no Tickets came in, the counts still zero", () => {
    const block = resolutionBlock(counts());

    expect(block.rows.map((r) => [r.count, r.percent])).toEqual([
      [0, "—"],
      [0, "—"],
      [0, "—"],
      [0, "—"],
      [0, "—"],
    ]);
    expect(block.autoResolved).toEqual({ count: 0, percent: "—" });
    expect(block.handedOff).toEqual({ count: 0, percent: "—" });
  });
});
