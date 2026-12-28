import { describe, expect, it } from "vitest";
import { readRetryForm, retryNotice, retryQueuedBanner } from "./retry-words";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 27, 14, 0, seconds));
const formatTime = (date: Date) => `${date.getUTCHours()}:${String(date.getUTCMinutes()).padStart(2, "0")}`;
const FAILED = "0193f1c2-7a4b-7c3d-9e8f-0000000000a2";
const RETRY = "0193f1c2-7a4b-7c3d-9e8f-0000000000a3";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

describe("readRetryForm", () => {
  it("reads the failed reply's id, and nothing from a form the button couldn't have sent", () => {
    expect(readRetryForm(form({ actionId: FAILED }))).toEqual({ failedActionId: FAILED });
    expect(readRetryForm(form({ actionId: "" }))).toBeNull();
    expect(readRetryForm(form({}))).toBeNull();
  });
});

describe("retryNotice", () => {
  it("says nothing once the retry is queued", () => {
    expect(retryNotice({ ok: true, actionId: RETRY }, formatTime)).toBeNull();
  });

  it("says plainly who retried first and when, and that nothing more was sent", () => {
    expect(retryNotice({ ok: false, why: "already_retried", by: "Sam Rivera", at: at(0) }, formatTime)).toBe(
      "Already retried by Sam Rivera at 14:00. Your retry wasn't sent.",
    );
  });

  it.each([
    ["not_retryable", "This reply can't be retried any more. Nothing was sent."],
    ["changed_since_seen", "This Ticket changed since you opened it: a new email came in or someone replied from Gmail. Nothing was sent."],
    ["inbox_disconnected", "The Inbox is disconnected, so nothing can send it. Reconnect it in Settings, then retry. Nothing was sent."],
    ["unreadable_form", "Something went wrong. Reload the page and try again. Nothing was sent."],
  ] as const)("explains %s", (why, text) => {
    expect(retryNotice({ ok: false, why }, formatTime)).toBe(text);
  });
});

describe("retryQueuedBanner", () => {
  const view = { now: at(30), formatTime };
  const retries = new Map([[RETRY, { by: "Olive Operator", at: at(0) }]]);
  const replies = (retryState: string) => [
    { id: FAILED, kind: "send_reply" as const, state: "failed", retryOfActionId: null },
    { id: RETRY, kind: "send_reply" as const, state: retryState, retryOfActionId: FAILED },
  ];

  it("says who retried the reply, that it is queued, and what happens next while the Ticket is executing", () => {
    expect(retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("approved"), retries }, view)).toEqual({
      title: "Reply retried by Olive Operator, just now. Queued.",
      lines: ["It goes out again as a new send; nothing on the order runs again.", "The Ticket is answered when it's sent."],
    });
    expect(retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("executing"), retries }, { now: at(600), formatTime })?.title).toBe(
      "Reply retried by Olive Operator, 14:00. Queued.",
    );
  });

  it("is gone once the retry has run, the Ticket has moved on, or the Run was never retried", () => {
    expect(retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("succeeded"), retries }, view)).toBeNull();
    expect(retryQueuedBanner({ ticket: { status: "answered" }, actions: replies("approved"), retries }, view)).toBeNull();
    expect(retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("approved").slice(0, 1), retries }, view)).toBeNull();
  });
});
