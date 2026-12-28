import { describe, expect, it } from "vitest";
import { approvedBanner, deferredReplySince, refusalText, rejectedBanner, resultBanner } from "./decision-words";
import type { RunCard } from "./run-card";

const NOW = new Date("2026-12-28T15:00:00.000Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);
/** Stands in for the store-time formatter, so the tests show exactly where a time goes. */
const formatTime = (date: Date) => `<${date.toISOString().slice(11, 16)}>`;
const OLIVE = "0193f5a0-0000-7000-8000-00000000000a";
const SAM = "0193f5a0-0000-7000-8000-00000000000b";

describe("refusalText", () => {
  it("names who decided first and when, and what they decided", () => {
    expect(refusalText({ ok: false, why: "already_decided", decision: "approved", by: "Sam Rivera", at: ago(90) }, formatTime)).toBe(
      "Already decided by Sam Rivera at <14:58>: approved. Your decision wasn't applied.",
    );
    expect(refusalText({ ok: false, why: "already_decided", decision: "rejected", by: "Sam Rivera", at: ago(90) }, formatTime)).toBe(
      "Already decided by Sam Rivera at <14:58>: rejected. Your decision wasn't applied.",
    );
  });

  it.each([
    ["withdrawn", "This plan was withdrawn before anyone decided. Nothing was sent or changed."],
    ["changed_since_seen", "This Ticket changed since you opened it: a new email came in or someone replied from Gmail. Nothing was sent or changed."],
    ["invalid_edit", "Your edited reply can't replace the draft: it's blank, the same as the draft, or over 10,000 characters. Nothing was sent or changed."],
    ["nothing_to_decide", "There's no plan waiting for a decision on this Ticket. Nothing was sent or changed."],
    ["unreadable_form", "Something went wrong. Reload the page and try again. Nothing was sent or changed."],
  ] as const)("says plainly that nothing ran when the plan is %s", (why, text) => {
    expect(refusalText({ ok: false, why }, formatTime)).toBe(text);
  });
});

describe("approvedBanner", () => {
  const steps = ["Refund Ceramic Mug ×2, $36.00", "Send the reply below to Bob"];
  const queued = { kind: "queued" } as const;
  const view = { viewerId: OLIVE, now: NOW, formatTime, edited: false, steps, hasOrder: true, stage: queued, replyDeferralHours: 24 };
  const RECHECK = "The order is re-checked first. If it changed since the agent looked, nothing runs and the Ticket comes back to you.";
  const RUNNING = "The steps are running now. When they finish the Ticket is answered, or it comes back to you if one fails.";
  const waitingSince = (since: Date, givesUp: string) =>
    `The Inbox is disconnected, so the reply hasn't been sent. It has waited since ${formatTime(since)}. Reconnect the Inbox in Settings and it goes out. If it is still disconnected at ${givesUp}, the reply won't be sent and the Ticket comes back to you.`;

  it("says who approved, just now, queued, lists the steps and that the order is re-checked first", () => {
    const banner = approvedBanner({ by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) }, view);
    expect(banner).toMatchObject({ steps, editedBy: null });
    expect(banner.title.text).toBe("Approved by Olive Operator, just now. Queued.");
    expect(banner.note.text).toBe(RECHECK);
  });

  it("says it is running once the executor has started, without the re-check", () => {
    const banner = approvedBanner({ by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) }, { ...view, stage: { kind: "running" } });
    expect(banner.title.text).toBe("Approved by Olive Operator, just now. Running.");
    expect(banner.note.text).toBe(RUNNING);
  });

  it("says the reply is waiting for the Inbox, since when and when it gives up", () => {
    const banner = approvedBanner(
      { by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) },
      { ...view, stage: { kind: "waiting", since: ago(2 * 3600) }, replyDeferralHours: 5 },
    );
    expect(banner.title.text).toBe("Approved by Olive Operator, just now. The reply is waiting for the Inbox.");
    expect(banner.note.text).toBe(waitingSince(ago(2 * 3600), "<18:00>"));
  });

  it("carries every version of the title and note it can move through, so the banner keeps its size", () => {
    const queuedBanner = approvedBanner({ by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) }, view);
    expect(queuedBanner.title.versions).toEqual([
      "Approved by Olive Operator, just now. Queued.",
      "Approved by Olive Operator, just now. Running.",
      "Approved by Olive Operator, just now. The reply is waiting for the Inbox.",
    ]);
    expect(queuedBanner.note.versions).toEqual([RECHECK, RUNNING, waitingSince(NOW, "<15:00>")]);
    const running = approvedBanner({ by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) }, { ...view, stage: { kind: "running" } });
    expect(running.title.versions).toEqual(queuedBanner.title.versions);
    expect(running.note.versions).toEqual(queuedBanner.note.versions);
  });

  it("mentions your edited reply and marks the reply edited by you", () => {
    const banner = approvedBanner({ by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) }, { ...view, edited: true });
    expect(banner.title.text).toBe("Approved with your edited reply by Olive Operator, just now. Queued.");
    expect(banner.editedBy).toBe("Edited by you");
  });

  it("names a colleague's edit as theirs and gives the time once it isn't just now", () => {
    const banner = approvedBanner({ by: "Olive Operator", byOperatorId: OLIVE, at: ago(60) }, { ...view, viewerId: SAM, edited: true });
    expect(banner.title.text).toBe("Approved with an edited reply by Olive Operator, <14:59>. Queued.");
    expect(banner.editedBy).toBe("Edited by Olive Operator");
  });

  it("has no order re-check to mention when the Run read no order", () => {
    const banner = approvedBanner({ by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) }, { ...view, steps: ["Send the reply below to Bob"], hasOrder: false });
    expect(banner.note.text).toBe("Nothing has run yet.");
  });
});

describe("rejectedBanner", () => {
  it("names the Operator, the reason and the note, and that nothing was sent or changed", () => {
    expect(
      rejectedBanner({ by: "Olive Operator", at: ago(5), reason: "policy_disallows", note: "Final sale item" }, { now: NOW, formatTime }),
    ).toEqual({
      title: "Rejected by Olive Operator, just now: The Store policy doesn't allow this",
      note: "Final sale item",
      outcome: "Nothing was sent or changed. The Ticket moved to Needs you.",
    });
  });

  it("leaves the reason out for a rejection recorded without one", () => {
    expect(rejectedBanner({ by: "Olive Operator", at: ago(600), reason: null, note: null }, { now: NOW, formatTime })).toMatchObject({
      title: "Rejected by Olive Operator, <14:50>",
      note: null,
    });
  });
});

describe("resultBanner", () => {
  const view = { viewerId: OLIVE, now: NOW, formatTime, replyDeferralHours: 24, stage: { kind: "queued" } as const };
  const steps = [{ title: "Refund Ceramic Mug ×2, $36.00" }, { title: "Send the reply below to Bob" }];
  const approved = { kind: "approved", by: "Olive Operator", byOperatorId: OLIVE, at: ago(5) } as const;
  const rejected = { kind: "rejected", by: "Olive Operator", byOperatorId: OLIVE, at: ago(5), reason: "other", note: null } as const;
  const card = (decision: typeof approved | typeof rejected, editedText: string | null = null) => ({
    decision,
    actions: [
      { kind: "refund_order", editedText: null },
      { kind: "send_reply", editedText },
    ] as const,
    planSteps: steps,
    // Only whether the Run read an order matters here.
    snapshot: {} as NonNullable<RunCard["snapshot"]>,
  });

  it("shows the approved banner, with the plan's steps and the edit, while the approved Ticket is executing", () => {
    const shown = resultBanner(card(approved, "Hi Bob, sorted."), { status: "executing", statusReasonCode: null }, view);
    expect(shown?.kind).toBe("approved");
    if (shown?.kind !== "approved") return;
    expect(shown.banner).toMatchObject({ steps: ["Refund Ceramic Mug ×2, $36.00", "Send the reply below to Bob"], editedBy: "Edited by you" });
    expect(shown.banner.title.text).toBe("Approved with your edited reply by Olive Operator, just now. Queued.");
    expect(shown.banner.note.text).toBe(
      "The order is re-checked first. If it changed since the agent looked, nothing runs and the Ticket comes back to you.",
    );
  });

  it("moves on with the Run's stage", () => {
    const executing = { status: "executing", statusReasonCode: null };
    const running = resultBanner(card(approved), executing, { ...view, stage: { kind: "running" } });
    const waiting = resultBanner(card(approved), executing, { ...view, stage: { kind: "waiting", since: ago(3600) } });
    expect(running?.kind === "approved" && running.banner.title.text).toBe("Approved by Olive Operator, just now. Running.");
    expect(waiting?.kind === "approved" && waiting.banner.title.text).toBe("Approved by Olive Operator, just now. The reply is waiting for the Inbox.");
  });

  it("shows the rejected banner while the Ticket needs the Operator because of that rejection", () => {
    expect(resultBanner(card(rejected), { status: "needs_operator", statusReasonCode: "rejected" }, { ...view, stage: { kind: "came_back" } })).toEqual({
      kind: "rejected",
      banner: { title: "Rejected by Olive Operator, just now: Other", note: null, outcome: "Nothing was sent or changed. The Ticket moved to Needs you." },
    });
  });

  it.each([
    ["an approved plan once the Ticket moved on", card(approved), { status: "answered", statusReasonCode: null }, { kind: "done" }],
    ["an approved plan that came back to the Operator", card(approved), { status: "needs_operator", statusReasonCode: "action_failed" }, { kind: "came_back" }],
    ["a rejected plan once the Ticket needs the Operator for another reason", card(rejected), { status: "needs_operator", statusReasonCode: "action_failed" }, { kind: "came_back" }],
    ["a rejected plan on a reopened Ticket", card(rejected), { status: "processing", statusReasonCode: null }, null],
    ["a plan still waiting", { ...card(approved), decision: { kind: "pending", since: ago(60) } }, { status: "awaiting_approval", statusReasonCode: null }, null],
  ] as const)("shows no banner for %s", (_case, aCard, ticket, stage) => {
    expect(resultBanner(aCard, ticket, { ...view, stage })).toBeNull();
  });
});

describe("deferredReplySince", () => {
  const since = new Date("2026-12-27T14:00:00Z");
  it.each([
    { state: "approved", kind: "send_reply", deferredSince: since, waiting: since },
    { state: "approved", kind: "send_reply", deferredSince: null, waiting: null },
    { state: "executing", kind: "send_reply", deferredSince: since, waiting: null },
    { state: "failed", kind: "send_reply", deferredSince: since, waiting: null },
    { state: "approved", kind: "refund_order", deferredSince: since, waiting: null },
  ] as const)("a $state $kind deferred since $deferredSince waits since $waiting", ({ waiting, ...action }) => {
    expect(deferredReplySince([action])).toEqual(waiting);
  });
});
