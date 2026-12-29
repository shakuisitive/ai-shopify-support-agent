import { describe, expect, it } from "vitest";
import { buildSendReply, buildUpdateShippingAddress, serialisePayload } from "../store/actions";
import { ESCALATION_GUIDANCE } from "./guidance";
import { inboxAddressOf, needsYouView, outcomeItem, shopifyOrderUrl, type NeedsYouAction, type NeedsYouInput, type Settlement } from "./needs-you";

const T0 = new Date("2026-12-27T09:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const formatTime = (date: Date) => `t+${(date.getTime() - T0.getTime()) / 60_000}m`;
const TICKET = "0193f1c2-7a4b-7c3d-9e8f-000000000001";
const ORDER = "gid://shopify/Order/5002";

const addressPayload = serialisePayload(
  buildUpdateShippingAddress({
    actionId: "0193f1c2-7a4b-7c3d-9e8f-0000000000a1",
    ticketId: TICKET,
    orderId: ORDER,
    address: { address1: "12 Elm Street", address2: null, city: "Albany", provinceCode: "NY", zip: "12207", countryCode: "US" },
  }),
);
const replyPayload = serialisePayload(buildSendReply({ actionId: "0193f1c2-7a4b-7c3d-9e8f-0000000000a2", ticketId: TICKET, text: "Done." }));

function change(over: Partial<NeedsYouAction> = {}): NeedsYouAction {
  return {
    id: "0193f1c2-7a4b-7c3d-9e8f-0000000000a1",
    kind: "update_shipping_address",
    state: "failed",
    failureText: null,
    failureReasonCode: null,
    reconcileResult: null,
    withdrawnBecause: null,
    changedFields: null,
    retryOfActionId: null,
    payload: addressPayload,
    deferredSince: null,
    ...over,
  };
}

function reply(over: Partial<NeedsYouAction> = {}): NeedsYouAction {
  return change({
    id: "0193f1c2-7a4b-7c3d-9e8f-0000000000a2",
    kind: "send_reply",
    state: "superseded",
    withdrawnBecause: "change_did_not_succeed",
    payload: replyPayload,
    ...over,
  });
}

function input(over: Partial<NeedsYouInput> = {}): NeedsYouInput {
  return {
    ticket: { status: "needs_operator", statusReasonCode: "action_failed", waitingSince: at(0) },
    run: { route: "approval", reasonCodes: ["mutating_action"], reply: "Done." },
    actions: [],
    settlements: new Map(),
    storeDomain: "demo-store.myshopify.com",
    inboxAddress: "support@demo-store.test",
    inboxConnected: true,
    now: at(30),
    formatTime,
    ...over,
  };
}

const outcome = (over: Partial<NeedsYouInput>) => {
  const view = needsYouView(input(over));
  if (view?.kind !== "outcome") throw new Error(`expected an outcome view, got ${view?.kind}`);
  return view;
};

describe("needsYouView, a change or reply that didn't go through", () => {
  it("shows Shopify's message for a failed change and says the reply was not sent", () => {
    const view = outcome({
      actions: [change({ failureText: "Cannot cancel an order that has outstanding fulfillments" }), reply()],
    });

    expect(view.title).toBe("The address change didn't go through. The reply was not sent.");
    expect(view.items).toEqual([
      {
        actionId: change().id,
        heading: "Address change: didn't go through",
        said: { label: "Shopify said", text: "Cannot cancel an order that has outstanding fulfillments" },
        lines: [],
        orderUrl: "https://demo-store.myshopify.com/admin/orders/5002",
        canSettle: false,
        retry: null,
      },
    ]);
    expect(view.next).toBe(
      "Nothing changed on the order and nothing reached the customer. Reply from support@demo-store.test if they need an answer; the Ticket is answered when your reply is sent.",
    );
  });

  it("labels the app's own reason for a failed change as the reason, not as Shopify's words", () => {
    const view = outcome({ actions: [change({ failureText: "Shopify throttled the request", failureReasonCode: "store_unavailable" }), reply()] });
    expect(view.items[0]!.said).toEqual({ label: "Why", text: "Shopify throttled the request" });
  });

  it("shows what reconcile found, when it last checked and the order link for an unknown change, with the settle buttons", () => {
    const view = outcome({
      actions: [
        change({
          state: "unknown",
          failureText: "fetch failed mid-request",
          reconcileResult: { checkedAt: at(12).toISOString(), outcome: "couldnt_check", read: "Couldn't check: Shopify couldn't be reached" },
        }),
        reply(),
      ],
    });

    expect(view.title).toBe("Not sure the address change happened. The reply was not sent.");
    expect(view.items).toEqual([
      {
        actionId: change().id,
        heading: "Address change: not sure it happened",
        said: { label: "Why it's unclear", text: "fetch failed mid-request" },
        lines: ["Last check: Couldn't check: Shopify couldn't be reached", "Last checked t+12m. It's checked again every few minutes."],
        orderUrl: "https://demo-store.myshopify.com/admin/orders/5002",
        canSettle: true,
        retry: null,
      },
    ]);
    expect(view.next).toBe(
      "Check the order in Shopify, then say whether it happened.",
    );
  });

  it("says a check that found nothing isn't repeated, and says when nothing has checked yet", () => {
    const found = outcomeItem(
      change({ state: "unknown", reconcileResult: { checkedAt: at(3).toISOString(), outcome: "not_confirmed", read: "The order still has the old address" } }),
      { settlements: new Map(), storeDomain: "demo-store.myshopify.com", formatTime },
    );
    expect(found.lines).toEqual(["Last check: The order still has the old address", "Last checked t+3m."]);
    const unchecked = outcomeItem(change({ state: "unknown", reconcileResult: null }), {
      settlements: new Map(),
      storeDomain: "demo-store.myshopify.com",
      formatTime,
    });
    expect(unchecked.lines).toEqual(["Not checked yet."]);
  });

  it("words a refund check stored with Shopify's refund id plainly", () => {
    const view = outcome({
      actions: [
        change({
          state: "unknown",
          reconcileResult: {
            checkedAt: at(20).toISOString(),
            outcome: "not_confirmed",
            read: "The order has no refund with this Action's id in its note",
          },
        }),
        change({
          state: "succeeded",
          reconcileResult: {
            checkedAt: at(20).toISOString(),
            outcome: "confirmed",
            read: "The order has refund gid://shopify/Refund/991 with this Action's id in its note",
          },
        }),
      ],
    });
    const lines = view.items.flatMap((item) => item.lines).join("\n");
    expect(lines).toContain("Last check: The order has no refund from this Action");
    expect(lines).toContain("A later check confirmed it, t+20m: The order has the refund this Action made");
    expect(lines).not.toContain("gid://");
  });

  it("says plainly that a change a later check confirmed happened, that the reply was not sent, and to reply from Gmail", () => {
    const view = outcome({
      actions: [
        change({
          state: "succeeded",
          failureText: "fetch failed mid-request",
          reconcileResult: { checkedAt: at(20).toISOString(), outcome: "confirmed", read: "The order has the new address" },
        }),
        reply(),
      ],
    });

    expect(view.title).toBe("The address change happened, but the reply was not sent.");
    expect(view.items).toEqual([
      {
        actionId: change().id,
        heading: "Address change: done",
        said: null,
        lines: ["A later check confirmed it, t+20m: The order has the new address"],
        orderUrl: "https://demo-store.myshopify.com/admin/orders/5002",
        canSettle: false,
        retry: null,
      },
    ]);
    expect(view.next).toBe(
      "The customer hasn't been told. Reply from support@demo-store.test; the Ticket is answered when your reply is sent.",
    );
  });

  it("says the same for a reply withdrawn behind it before withdrawals stored a reason", () => {
    const view = outcome({ actions: [change({ state: "succeeded" }), reply({ withdrawnBecause: null })] });
    expect(view.title).toBe("The address change happened, but the reply was not sent.");
  });

  it("names the Operator who settled a change either way, keeping why it was unclear only when it didn't happen", () => {
    const settled = (happened: boolean): Map<string, Settlement> => new Map([[change().id, { by: "Sam Rivera", at: at(25), happened }]]);

    const happened = outcome({
      actions: [change({ state: "succeeded", failureText: "fetch failed mid-request" }), reply()],
      settlements: settled(true),
    });
    expect(happened.title).toBe("The address change happened, but the reply was not sent.");
    expect(happened.items[0]).toMatchObject({ heading: "Address change: done", said: null, lines: ["Sam Rivera said it happened, t+25m."] });

    const didnt = outcome({ actions: [change({ state: "failed", failureText: "fetch failed mid-request" }), reply()], settlements: settled(false) });
    expect(didnt.title).toBe("The address change didn't happen. The reply was not sent.");
    expect(didnt.items[0]).toMatchObject({
      heading: "Address change: didn't happen",
      said: { label: "Why it was unclear", text: "fetch failed mid-request" },
      lines: ["Sam Rivera said it didn't happen, t+25m."],
      canSettle: false,
    });
  });

  it("shows a failed reply's failure text, with no order link", () => {
    const view = outcome({
      run: { route: "auto", reasonCodes: [], reply: "Done." },
      actions: [reply({ state: "failed", withdrawnBecause: null, failureText: "Gmail didn't accept the message" })],
    });
    expect(view.title).toBe("The reply didn't go through.");
    expect(view.items).toEqual([
      {
        actionId: reply().id,
        heading: "Reply to the customer: didn't go through",
        said: { label: "Why", text: "Gmail didn't accept the message" },
        lines: [],
        orderUrl: null,
        canSettle: false,
        retry: { disabledNote: null },
      },
    ]);
    expect(view.next).toBe(
      "Nothing reached the customer. Retry send to send it again, or reply from support@demo-store.test; the Ticket is answered when your reply is sent.",
    );
  });

  it("offers Retry send for a failed reply after a change that succeeded, disabled with a note while the Inbox is disconnected", () => {
    const actions = [change({ state: "succeeded" }), reply({ state: "failed", withdrawnBecause: null, failureText: "Gmail refused it" })];
    expect(outcome({ actions }).items.map((item) => item.retry)).toEqual([null, { disabledNote: null }]);
    expect(outcome({ actions, inboxConnected: false }).items.map((item) => item.retry)).toEqual([
      null,
      { disabledNote: "The Inbox is disconnected, so nothing can send it. Reconnect it in Settings, then retry." },
    ]);
  });

  it("offers Retry send for a reply the Operator said didn't go out", () => {
    const settled = new Map([[reply().id, { by: "Sam Rivera", at: at(20), happened: false }]]);
    const view = outcome({ actions: [reply({ state: "failed", withdrawnBecause: null })], settlements: settled });
    expect(view.items).toEqual([expect.objectContaining({ heading: "Reply to the customer: didn't happen", retry: { disabledNote: null } })]);
  });

  it("shows only the latest try of a reply retried and failed again, with its own Retry send", () => {
    const retryId = "0193f1c2-7a4b-7c3d-9e8f-0000000000a3";
    const view = outcome({
      actions: [
        change({ state: "succeeded" }),
        reply({ state: "failed", withdrawnBecause: null, failureText: "first" }),
        reply({ id: retryId, state: "failed", withdrawnBecause: null, failureText: "second", retryOfActionId: reply().id }),
      ],
    });
    expect(view.title).toBe("The reply didn't go through.");
    expect(view.items.map((item) => [item.actionId, item.said?.text, item.retry])).toEqual([
      [change().id, undefined, null],
      [retryId, "second", { disabledNote: null }],
    ]);
  });

  it.each([
    ["failed", "failed"],
    ["unknown", "superseded"],
    ["succeeded", "superseded"],
    ["succeeded", "unknown"],
  ] as const)("never offers Retry send with a change %s and its reply %s", (changeState, replyState) => {
    const view = outcome({ actions: [change({ state: changeState }), reply({ state: replyState })] });
    expect(view.items.every((item) => item.retry === null)).toBe(true);
  });

  it("offers to settle an unknown reply, checking the thread in Gmail, after a change that succeeded", () => {
    const view = outcome({
      actions: [
        change({ state: "succeeded" }),
        reply({ state: "unknown", withdrawnBecause: null, failureText: "Gmail didn't answer", reconcileResult: null }),
      ],
    });
    expect(view.title).toBe("Not sure the reply was sent.");
    expect(view.items).toEqual([
      expect.objectContaining({ heading: "Address change: done", canSettle: false }),
      expect.objectContaining({ heading: "Reply to the customer: not sure it was sent", orderUrl: null, canSettle: true }),
    ]);
    expect(view.next).toBe("Check the thread in Gmail, then say whether it was sent.");
  });
});

describe("needsYouView, other reasons", () => {
  it("says what changed on the order in plain words", () => {
    const view = needsYouView(
      input({
        ticket: { status: "needs_operator", statusReasonCode: "order_changed", waitingSince: at(0) },
        actions: [
          change({ state: "stale", withdrawnBecause: "order_changed", changedFields: ["shippingAddress", "fulfillmentStatus"] }),
          reply({ state: "stale", withdrawnBecause: "order_changed", changedFields: ["shippingAddress", "fulfillmentStatus", "latestTrackingEvent"] }),
        ],
      }),
    );
    expect(view).toEqual({
      kind: "order_changed",
      title: "The order changed after the agent looked, so nothing ran.",
      changes: ["The shipping address changed", "The order's shipping status changed", "The carrier posted a new tracking update"],
      next: "Nothing was sent or changed. Check the order in Shopify and reply from support@demo-store.test.",
    });
  });

  it("hands an Escalated Ticket over with when it started waiting, guidance for its first code and the suggestion marked not sent", () => {
    const view = needsYouView(
      input({
        ticket: { status: "needs_operator", statusReasonCode: "legal_threat", waitingSince: at(-190) },
        run: { route: "escalate", reasonCodes: ["legal_threat", "upset_customer"], reply: "We're sorry to hear that." },
      }),
    );
    expect(view).toEqual({
      kind: "escalated",
      waitingSince: at(-190),
      why: "The agent handed it to a person because: customer mentions legal action; customer is upset.",
      guidance: ESCALATION_GUIDANCE.legal_threat,
      next: "No Actions were planned, so there is nothing to approve. Reply from support@demo-store.test; the Ticket is answered when your reply is sent.",
      suggestion: "We're sorry to hear that.",
      noSuggestion: null,
    });
  });

  it("tells the Operator to close a not-customer Ticket when nothing else is wrong", () => {
    const view = needsYouView(
      input({
        ticket: { status: "needs_operator", statusReasonCode: "not_a_customer", waitingSince: at(0) },
        run: { route: "escalate", reasonCodes: ["not_a_customer"], reply: null },
      }),
    );
    expect(view).toMatchObject({ guidance: ESCALATION_GUIDANCE.not_a_customer });
  });

  it.each(["chargeback_threat", "legal_threat", "abuse", "prompt_injection", "repeated_contact"] as const)(
    "puts the %s wording first and doesn't say to close a not-customer Ticket that carries it",
    (risk) => {
      const view = needsYouView(
        input({
          ticket: { status: "needs_operator", statusReasonCode: "not_a_customer", waitingSince: at(0) },
          run: { route: "escalate", reasonCodes: ["not_a_customer", risk], reply: null },
        }),
      );
      expect(view?.kind).toBe("escalated");
      const guidance = view?.kind === "escalated" ? view.guidance : "";
      expect(guidance.startsWith(ESCALATION_GUIDANCE[risk])).toBe(true);
      expect(guidance).not.toMatch(/close the ticket/i);
    },
  );

  it("says why an Escalated Ticket has no suggestion", () => {
    const view = needsYouView(
      input({
        ticket: { status: "needs_operator", statusReasonCode: "prompt_injection", waitingSince: at(0) },
        run: { route: "escalate", reasonCodes: ["prompt_injection", "abuse"], reply: null },
      }),
    );
    expect(view).toMatchObject({ suggestion: null, noSuggestion: "The agent never drafts replies to abusive messages." });
    const agentDown = needsYouView(
      input({
        ticket: { status: "needs_operator", statusReasonCode: "agent_unavailable", waitingSince: at(0) },
        run: null,
      }),
    );
    expect(agentDown).toMatchObject({
      kind: "escalated",
      why: "The agent handed it to a person because: agent couldn't run.",
      suggestion: null,
      noSuggestion: "The agent couldn't run, so it wrote no reply.",
    });
  });

  it("has no Needs-you view for a Ticket not needing the Operator, a rejected plan (its banner shows it) or a reopened Ticket", () => {
    expect(needsYouView(input({ ticket: { status: "answered", statusReasonCode: null, waitingSince: null } }))).toBeNull();
    for (const statusReasonCode of ["rejected", "reopened", null]) {
      expect(needsYouView(input({ ticket: { status: "needs_operator", statusReasonCode, waitingSince: at(0) } }))).toBeNull();
    }
  });
});

describe("inboxAddressOf", () => {
  it("names the address replies go out from, or the store's Gmail when none is connected", () => {
    expect(inboxAddressOf({ kind: "local" }, "support@demo-store.test")).toBe("support@demo-store.test");
    expect(inboxAddressOf({ kind: "connected", address: "help@demo-store.test" }, "support@demo-store.test")).toBe("help@demo-store.test");
    expect(inboxAddressOf({ kind: "disconnected", address: null }, "support@demo-store.test")).toBe("the store's Gmail");
  });
});

describe("shopifyOrderUrl", () => {
  it("links an order's admin page from its id, and nothing for an id it can't read", () => {
    expect(shopifyOrderUrl("demo-store.myshopify.com", ORDER)).toBe("https://demo-store.myshopify.com/admin/orders/5002");
    expect(shopifyOrderUrl("demo-store.myshopify.com", "gid://shopify/Customer/7")).toBeNull();
    expect(shopifyOrderUrl("demo-store.myshopify.com", null)).toBeNull();
    expect(shopifyOrderUrl(null, ORDER)).toBeNull();
  });
});
