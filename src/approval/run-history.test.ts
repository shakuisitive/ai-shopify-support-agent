import { describe, expect, it } from "vitest";
import { actionFates, type HistoryAction, type HistoryContext } from "./run-history";

const action = (over: Partial<HistoryAction> & Pick<HistoryAction, "kind" | "state">): HistoryAction => ({
  id: `a-${Math.random()}`,
  withdrawnBecause: null,
  changedFields: null,
  retryOfActionId: null,
  reconcileResult: null,
  ...over,
});

const none: HistoryContext = { settlements: new Map(), retries: new Map(), rejections: new Map() };
const CONFIRMED = { checkedAt: "2026-12-27T09:00:00.000Z", outcome: "confirmed", read: "The order was cancelled at 09:00" };

describe("actionFates", () => {
  it("says a done Action is done, and when a later check confirmed it", () => {
    const fates = actionFates(
      [action({ kind: "refund_order", state: "succeeded", reconcileResult: CONFIRMED }), action({ kind: "send_reply", state: "succeeded" })],
      none,
    );
    expect(fates.map(({ text, why }) => ({ text, why }))).toEqual([
      { text: "Refund: done", why: "A later check confirmed it" },
      { text: "Reply to the customer: done", why: null },
    ]);
  });

  it("gives each withdrawal reason in words", () => {
    const fates = actionFates(
      [
        action({ kind: "refund_order", state: "superseded", withdrawnBecause: "new_message" }),
        action({ kind: "send_reply", state: "superseded", withdrawnBecause: "operator_reply" }),
        action({ kind: "send_reply", state: "superseded", withdrawnBecause: "change_did_not_succeed" }),
        action({ kind: "send_reply", state: "superseded", withdrawnBecause: "refund_window_closed" }),
      ],
      none,
    );
    expect(fates.map(({ text, why }) => ({ text, why }))).toEqual([
      { text: "Refund: withdrawn", why: "The customer wrote again" },
      { text: "Reply to the customer: withdrawn", why: "Someone replied from Gmail" },
      { text: "Reply to the customer: withdrawn", why: "The change before it didn't go through, or may not have" },
      { text: "Reply to the customer: withdrawn", why: "The refund window closed" },
    ]);
  });

  it("says what changed on the order for a plan that went out of date", () => {
    const [fate] = actionFates(
      [action({ kind: "update_shipping_address", state: "stale", withdrawnBecause: "order_changed", changedFields: ["shippingAddress", "fulfillmentStatus"] })],
      none,
    );
    expect(fate).toMatchObject({
      text: "Address change: withdrawn, out of date",
      why: "The shipping address changed. The order's shipping status changed",
    });
  });

  it("gives a withdrawn Action with no stored reason a plain line, never a blank", () => {
    const fates = actionFates(
      [action({ kind: "refund_order", state: "superseded" }), action({ kind: "refund_order", state: "stale", changedFields: [] })],
      none,
    );
    expect(fates.map((f) => f.why)).toEqual(["No reason was recorded", "No reason was recorded"]);
  });

  it("names who rejected a plan, with the reason and note", () => {
    const refund = action({ kind: "refund_order", state: "rejected" });
    const reply = action({ kind: "send_reply", state: "rejected" });
    const old = action({ kind: "send_reply", state: "rejected" });
    const fates = actionFates([refund, reply, old], {
      ...none,
      rejections: new Map([
        [refund.id, { by: "Sam Rivera", reason: "wrong_amount_or_items", note: "Only one mug was broken" }],
        [reply.id, { by: "Sam Rivera", reason: "will_reply_myself", note: null }],
      ]),
    });
    expect(fates.map(({ text, why }) => ({ text, why }))).toEqual([
      { text: "Refund: rejected by Sam Rivera", why: "Wrong amount or items: Only one mug was broken" },
      { text: "Reply to the customer: rejected by Sam Rivera", why: "I'll reply to the customer myself" },
      { text: "Reply to the customer: rejected", why: null },
    ]);
  });

  it("names the Operator who settled an unclear Action either way", () => {
    const happened = action({ kind: "cancel_order", state: "succeeded" });
    const didnt = action({ kind: "update_shipping_address", state: "failed" });
    const fates = actionFates([happened, didnt], {
      ...none,
      settlements: new Map([
        [happened.id, { by: "Sam Rivera", at: new Date(), happened: true }],
        [didnt.id, { by: "Olive Operator", at: new Date(), happened: false }],
      ]),
    });
    expect(fates.map(({ text, why }) => ({ text, why }))).toEqual([
      { text: "Cancellation: done, settled by Sam Rivera", why: null },
      { text: "Address change: didn't happen, settled by Olive Operator", why: null },
    ]);
  });

  it("says a failed reply was retried and by whom, and marks the retry", () => {
    const failed = action({ kind: "send_reply", state: "failed" });
    const retry = action({ kind: "send_reply", state: "succeeded", retryOfActionId: failed.id });
    const fates = actionFates([failed, retry], { ...none, retries: new Map([[retry.id, { by: "Sam Rivera", at: new Date() }]]) });
    expect(fates.map(({ text, why }) => ({ text, why }))).toEqual([
      { text: "Reply to the customer: didn't go through, retried by Sam Rivera", why: null },
      { text: "Reply to the customer, sent again: done", why: null },
    ]);
  });

  it("says plainly where a live or unclear Action stands", () => {
    const fates = actionFates(
      [
        action({ kind: "refund_order", state: "unknown" }),
        action({ kind: "send_reply", state: "unknown" }),
        action({ kind: "refund_order", state: "failed" }),
        action({ kind: "send_reply", state: "awaiting_approval" }),
        action({ kind: "send_reply", state: "approved" }),
        action({ kind: "send_reply", state: "executing" }),
      ],
      none,
    );
    expect(fates.map((f) => f.text)).toEqual([
      "Refund: not sure it happened",
      "Reply to the customer: not sure it was sent",
      "Refund: didn't go through",
      "Reply to the customer: waiting for approval",
      "Reply to the customer: approved, queued",
      "Reply to the customer: running",
    ]);
  });

  it("tones each fate so the list can colour it", () => {
    const fates = actionFates(
      [
        action({ kind: "send_reply", state: "succeeded" }),
        action({ kind: "send_reply", state: "superseded" }),
        action({ kind: "send_reply", state: "rejected" }),
        action({ kind: "send_reply", state: "failed" }),
        action({ kind: "send_reply", state: "unknown" }),
        action({ kind: "send_reply", state: "approved" }),
      ],
      none,
    );
    expect(fates.map((f) => f.tone)).toEqual(["done", "withdrawn", "rejected", "failed", "failed", "open"]);
  });
});
