import { describe, expect, it } from "vitest";
import { REASON_CODES } from "../agent/result";
import { reasonText, REASON_TEXT } from "./reason-text";
import { TICKET_REASON_CODES } from "./status";

describe("the Reason code wording", () => {
  it("has plain words for every Run-level and Ticket-level code, and nothing else", () => {
    const codes = [...REASON_CODES, ...TICKET_REASON_CODES];
    for (const code of codes) expect(reasonText(code), code).toMatch(/\S/);
    expect(Object.keys(REASON_TEXT).sort()).toEqual([...codes].sort());
  });

  it("uses the agreed words", () => {
    expect(reasonText("legal_threat")).toBe("Customer mentions legal action");
    expect(reasonText("reopened")).toBe("You reopened this Ticket");
    expect(reasonText("agent_unavailable")).toBe("Agent couldn't run");
    expect(reasonText("budget_exhausted")).toBe("Agent's spending limit reached");
  });

  it("has no words for a code it doesn't know", () => {
    expect(reasonText("not_a_code")).toBeNull();
    expect(reasonText("toString")).toBeNull();
  });
});
