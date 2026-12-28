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
  const queued = { kind: "queued" } as const;
  const view = { now: at(30), formatTime, replyDeferralHours: 24, stage: queued };
  const retries = new Map([[RETRY, { by: "Olive Operator", at: at(0) }]]);
  const replies = (retryState: string, deferredSince: Date | null = null) => [
    { id: FAILED, kind: "send_reply" as const, state: "failed", retryOfActionId: null, deferredSince: null },
    { id: RETRY, kind: "send_reply" as const, state: retryState, retryOfActionId: FAILED, deferredSince },
  ];
  const AGAIN = "It goes out again as a new send; nothing on the order runs again.";
  const WAITING =
    "The Inbox is disconnected, so the reply hasn't been sent. It has waited since 14:00. Reconnect the Inbox in Settings and it goes out. If it is still disconnected at 14:00, the reply won't be sent and the Ticket comes back to you.";

  it("says who retried the reply, that it is queued, and what happens next while the Ticket is executing", () => {
    const banner = retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("approved"), retries }, view);
    expect(banner?.title.text).toBe("Reply retried by Olive Operator, just now. Queued.");
    expect(banner?.note.text).toBe("It hasn't been sent yet. The Ticket is answered when it's sent.");
    expect(banner?.lines).toEqual([AGAIN]);
    const later = retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("approved"), retries }, { ...view, now: at(600) });
    expect(later?.title.text).toBe("Reply retried by Olive Operator, 14:00. Queued.");
  });

  it("says the retried reply is being sent once the executor has it", () => {
    const banner = retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("executing"), retries }, { ...view, stage: { kind: "running" } });
    expect(banner?.title.text).toBe("Reply retried by Olive Operator, just now. Running.");
    expect(banner?.note.text).toBe("It's being sent now. The Ticket is answered when it's sent, or comes back to you if it fails.");
  });

  it("says the retried reply is waiting for the Inbox, since when and when it gives up, while the Inbox is disconnected", () => {
    const banner = retryQueuedBanner(
      { ticket: { status: "executing" }, actions: replies("approved", at(10)), retries },
      { ...view, stage: { kind: "waiting", since: at(10) } },
    );
    expect(banner?.title.text).toBe("Reply retried by Olive Operator, just now. The reply is waiting for the Inbox.");
    expect(banner?.note.text).toBe(WAITING);
    expect(banner?.lines).toEqual([AGAIN]);
  });

  it("carries every version of its title and note, so the banner keeps its size as the retry moves on", () => {
    const banner = retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("approved"), retries }, view);
    expect(banner?.title.versions).toHaveLength(3);
    expect(banner?.note.versions).toEqual([
      "It hasn't been sent yet. The Ticket is answered when it's sent.",
      "It's being sent now. The Ticket is answered when it's sent, or comes back to you if it fails.",
      WAITING,
    ]);
  });

  it("stays, running, after the retry was sent until the Ticket is answered", () => {
    const banner = retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("succeeded"), retries }, { ...view, stage: { kind: "running" } });
    expect(banner?.title.text).toBe("Reply retried by Olive Operator, just now. Running.");
  });

  it("is gone once the Ticket has moved on, or the Run was never retried", () => {
    expect(retryQueuedBanner({ ticket: { status: "answered" }, actions: replies("succeeded"), retries }, { ...view, stage: { kind: "done" } })).toBeNull();
    expect(retryQueuedBanner({ ticket: { status: "needs_operator" }, actions: replies("failed"), retries }, { ...view, stage: { kind: "came_back" } })).toBeNull();
    expect(retryQueuedBanner({ ticket: { status: "executing" }, actions: replies("approved").slice(0, 1), retries }, view)).toBeNull();
  });
});
