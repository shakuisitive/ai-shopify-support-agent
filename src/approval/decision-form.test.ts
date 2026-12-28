import { describe, expect, it } from "vitest";
import { readDecisionForm, REJECT_NOTE_MAX_CHARS } from "./decision-form";

const RUN_ID = "0193f5a0-0000-7000-8000-000000000001";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.append(name, value);
  return data;
}

describe("readDecisionForm", () => {
  it("reads an approval of the Run the Operator saw", () => {
    expect(readDecisionForm(form({ runId: RUN_ID, decision: "approve" }))).toEqual({ runId: RUN_ID, decision: { kind: "approve" } });
  });

  it("reads an approval with the edited reply as typed, leaving the checks on it to decideRun", () => {
    expect(readDecisionForm(form({ runId: RUN_ID, decision: "approve_edited", text: "  Hi Bob,\nsorted. " }))).toEqual({
      runId: RUN_ID,
      decision: { kind: "approve_edited", text: "  Hi Bob,\nsorted. " },
    });
  });

  it("reads a rejection with its reason and trimmed note, a blank note counting as none", () => {
    expect(readDecisionForm(form({ runId: RUN_ID, decision: "reject", reason: "policy_disallows", note: "  Final sale item " }))).toEqual({
      runId: RUN_ID,
      decision: { kind: "reject", reason: "policy_disallows", note: "Final sale item" },
    });
    expect(readDecisionForm(form({ runId: RUN_ID, decision: "reject", reason: "other", note: "   " }))).toEqual({
      runId: RUN_ID,
      decision: { kind: "reject", reason: "other" },
    });
  });

  it("accepts a note of exactly the longest length", () => {
    const note = "n".repeat(REJECT_NOTE_MAX_CHARS);
    expect(readDecisionForm(form({ runId: RUN_ID, decision: "reject", reason: "other", note }))?.decision).toEqual({ kind: "reject", reason: "other", note });
  });

  it.each([
    ["no Run id", { decision: "approve" }],
    ["an unknown decision", { runId: RUN_ID, decision: "approve_all" }],
    ["no decision", { runId: RUN_ID }],
    ["an edit with no text field", { runId: RUN_ID, decision: "approve_edited" }],
    ["a rejection with no reason", { runId: RUN_ID, decision: "reject" }],
    ["a reason not on the list", { runId: RUN_ID, decision: "reject", reason: "too_expensive" }],
    ["a note over the longest length", { runId: RUN_ID, decision: "reject", reason: "other", note: "n".repeat(REJECT_NOTE_MAX_CHARS + 1) }],
  ])("reads nothing from a form with %s", (_case, fields) => {
    expect(readDecisionForm(form(fields))).toBeNull();
  });
});
