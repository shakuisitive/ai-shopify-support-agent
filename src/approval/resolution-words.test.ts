import { describe, expect, it } from "vitest";
import { resolutionStrip } from "./resolution-words";

describe("resolutionStrip", () => {
  it("says the agent handled an Auto-resolved Ticket on its own", () => {
    expect(resolutionStrip("auto_resolved", { approvedBy: null, editedBy: null })).toEqual({
      label: "Auto-resolved",
      how: "The agent handled it on its own: the routing rules let its plan run without anyone approving it.",
    });
  });

  it("names who approved the plan, and who edited the reply", () => {
    expect(resolutionStrip("approved", { approvedBy: "Sam Rivera", editedBy: null })).toEqual({
      label: "Approved",
      how: "Sam Rivera approved the agent's plan, and the reply went out as the agent wrote it.",
    });
    expect(resolutionStrip("edited", { approvedBy: "Sam Rivera", editedBy: "Ana Ortiz" })).toEqual({
      label: "Edited",
      how: "Ana Ortiz edited the agent's reply before it went out.",
    });
  });

  it("falls back to an Operator when no name was found", () => {
    expect(resolutionStrip("approved", { approvedBy: null, editedBy: null })?.how).toBe(
      "An Operator approved the agent's plan, and the reply went out as the agent wrote it.",
    );
    expect(resolutionStrip("edited", { approvedBy: "Sam Rivera", editedBy: null })?.how).toBe(
      "Sam Rivera edited the agent's reply before it went out.",
    );
  });

  it("says a person handled an Operator-handled Ticket", () => {
    expect(resolutionStrip("operator_handled", { approvedBy: null, editedBy: null })).toEqual({
      label: "Operator-handled",
      how: "A person handled it: it came to Needs you, or an Operator rejected the plan, replied from Gmail, closed it, retried a send or said whether a change happened.",
    });
  });

  it("has nothing to say without a Resolution", () => {
    expect(resolutionStrip(null, { approvedBy: "Sam Rivera", editedBy: null })).toBeNull();
  });
});
