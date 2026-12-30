import { describe, expect, it } from "vitest";
import { decisionBar } from "./decision-bar";
import { EDITED_REPLY_MAX_CHARS } from "./reply-edit";

const DRAFT = "Hi Bob,\n\nYour refund of $36.00 is on its way.";
const refund = ["refund_order", "send_reply"] as const;

describe("decisionBar", () => {
  it("offers to approve all of a Run's Actions, edit the reply or reject", () => {
    expect(decisionBar({ mode: "idle", actionKinds: refund, draft: DRAFT, edited: "" })).toEqual({
      approve: { label: "Approve all 2", decision: "approve", disabled: false },
      toggle: "Edit reply",
    });
  });

  it("says Approve reply for a reply-only Run", () => {
    expect(decisionBar({ mode: "idle", actionKinds: ["send_reply"], draft: DRAFT, edited: "" }).approve.label).toBe("Approve reply");
  });

  it("turns Edit reply into Cancel edit and keeps Approve with edits disabled while the text is still the draft", () => {
    expect(decisionBar({ mode: "editing", actionKinds: refund, draft: DRAFT, edited: DRAFT })).toEqual({
      approve: { label: "Approve with edits", decision: "approve_edited", disabled: true },
      toggle: "Cancel edit",
    });
  });

  it("counts only a real change: whitespace around the draft is the draft, blank is nothing", () => {
    const bar = (edited: string) => decisionBar({ mode: "editing", actionKinds: refund, draft: DRAFT, edited }).approve.disabled;
    expect(bar(`  ${DRAFT}\n`)).toBe(true);
    expect(bar("   \n ")).toBe(true);
    expect(bar(`${DRAFT} Thanks for waiting.`)).toBe(false);
  });

  it("keeps Approve with edits disabled for a reply longer than may be sent, and allows exactly the longest", () => {
    const bar = (edited: string) => decisionBar({ mode: "editing", actionKinds: refund, draft: DRAFT, edited }).approve.disabled;
    expect(bar("x".repeat(EDITED_REPLY_MAX_CHARS))).toBe(false);
    expect(bar("x".repeat(EDITED_REPLY_MAX_CHARS + 1))).toBe(true);
  });

  it("offers no reply editor for a Run without a reply", () => {
    expect(decisionBar({ mode: "idle", actionKinds: ["cancel_order"], draft: null, edited: "" })).toEqual({
      approve: { label: "Approve all 1", decision: "approve", disabled: false },
      toggle: null,
    });
  });
});
