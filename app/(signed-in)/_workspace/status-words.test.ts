import { describe, expect, it } from "vitest";
import { ticketStatusWords } from "./status-words";

describe("ticketStatusWords", () => {
  it("says an approved Ticket is queued while its reply can go out", () => {
    expect(ticketStatusWords("executing", { replyWaiting: false })).toEqual({ text: "Approved, queued", tone: "text-emerald-700" });
  });

  it("says the reply is waiting for the Inbox while the Inbox is disconnected", () => {
    expect(ticketStatusWords("executing", { replyWaiting: true })).toEqual({
      text: "Approved, reply waiting for the Inbox",
      tone: "text-amber-700",
    });
  });

  it("ignores a waiting reply once the Ticket has moved on", () => {
    expect(ticketStatusWords("needs_operator", { replyWaiting: true }).text).toBe("Needs you");
    expect(ticketStatusWords("answered", { replyWaiting: false }).text).toBe("Answered");
  });
});
