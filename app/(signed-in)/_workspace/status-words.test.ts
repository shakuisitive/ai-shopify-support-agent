import { describe, expect, it } from "vitest";
import { ticketStatusWords } from "./status-words";

describe("ticketStatusWords", () => {
  it("says an approved Ticket is queued until the executor starts, then running", () => {
    expect(ticketStatusWords("executing", { stage: { kind: "queued" } })).toEqual({ text: "Approved, queued", tone: "text-emerald-700" });
    expect(ticketStatusWords("executing", { stage: { kind: "running" } })).toEqual({ text: "Approved, running", tone: "text-emerald-700" });
  });

  it("says the reply is waiting for the Inbox while the Inbox is disconnected", () => {
    expect(ticketStatusWords("executing", { stage: { kind: "waiting", since: new Date() } })).toEqual({
      text: "Approved, reply waiting for the Inbox",
      tone: "text-amber-700",
    });
  });

  it("says queued for an executing Ticket without a stage", () => {
    expect(ticketStatusWords("executing", { stage: null }).text).toBe("Approved, queued");
  });

  it("follows the Ticket once it has moved on", () => {
    expect(ticketStatusWords("needs_operator", { stage: { kind: "came_back" } }).text).toBe("Needs you");
    expect(ticketStatusWords("answered", { stage: { kind: "done" } }).text).toBe("Answered");
  });
});
