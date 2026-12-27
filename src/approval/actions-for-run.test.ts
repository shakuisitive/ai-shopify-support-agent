import { describe, expect, it } from "vitest";
import type { AgentResult, Route } from "../agent/result";
import { buildCancelOrder, buildSendReply } from "../store/actions";
import { actionsForRun } from "./actions-for-run";

const TICKET = "01900000-0000-7000-8000-0000000000a1";
const CANCEL = "01900000-0000-7000-8000-0000000000c1";
const REPLY = "01900000-0000-7000-8000-0000000000c2";
const NEW = "01900000-0000-7000-8000-0000000000c9";
const ORDER = "gid://shopify/Order/5002";

const draft = { reply: "Your order #5002 is cancelled.", citedSectionIds: ["cancellation"], rationale: "The order is unfulfilled." };

function result(over: Partial<AgentResult>): AgentResult {
  return {
    intents: ["order_status"],
    confidence: 0.94,
    extracted: null,
    flags: [],
    route: "auto",
    reasonCodes: [],
    snapshot: null,
    draft,
    toolCalls: [],
    toolResults: [],
    actions: [],
    modelCalls: [],
    thresholdSides: null,
    retryable: false,
    outcome: "completed",
    ...over,
  };
}

const ids = () => {
  const pending = [NEW];
  return { ticketId: TICKET, newActionId: () => pending.shift() ?? "an-id-nobody-expected" };
};

const cancelAndReply = [
  buildCancelOrder({ actionId: CANCEL, ticketId: TICKET, orderId: ORDER, refund: true }),
  buildSendReply({ actionId: REPLY, ticketId: TICKET, text: draft.reply }),
];

describe("actionsForRun", () => {
  it.each<[string, Route]>([
    ["an Approval Run", "approval"],
    ["an Auto Run", "auto"],
  ])("keeps the change and its paired reply of %s, change first", (_, route) => {
    const built = actionsForRun(result({ route, actions: cancelAndReply }), ids());

    expect(built.map(({ id, kind, seq, ticketId }) => ({ id, kind, seq, ticketId }))).toEqual([
      { id: CANCEL, kind: "cancel_order", seq: 1, ticketId: TICKET },
      { id: REPLY, kind: "send_reply", seq: 2, ticketId: TICKET },
    ]);
  });

  it.each<[string, Route]>([
    ["a reply-only Auto Run", "auto"],
    ["a reply-only Approval Run", "approval"],
  ])("gives %s one reply built from its Draft", (_, route) => {
    const built = actionsForRun(result({ route, actions: [] }), ids());

    expect(built).toEqual([
      {
        id: NEW,
        ticketId: TICKET,
        kind: "send_reply",
        seq: 1,
        payload: `{"actionId":"${NEW}","kind":"send_reply","operation":"send_reply","ticketId":"${TICKET}","variables":{"text":"Your order #5002 is cancelled."}}`,
      },
    ]);
  });

  it.each<[string, Partial<AgentResult>]>([
    ["with a suggested reply", { route: "escalate" }],
    ["without a reply", { route: "escalate", draft: null, reasonCodes: ["draft_failed"], outcome: "draft_failed" }],
    ["after a store outage", { route: "escalate", draft: null, reasonCodes: ["store_unavailable"], outcome: "store_unavailable", retryable: true }],
  ])("gives an Escalate Run no Actions, %s", (_, over) => {
    expect(actionsForRun(result(over), ids())).toEqual([]);
  });

  it("stores each payload as exactly the bytes serialisePayload gives, keys sorted", () => {
    const [change] = actionsForRun(result({ route: "approval", actions: cancelAndReply }), ids());

    expect(change!.payload).toBe(
      `{"actionId":"${CANCEL}","kind":"cancel_order","operation":"orderCancel","orderId":"${ORDER}","ticketId":"${TICKET}","variables":{"notifyCustomer":false,"orderId":"${ORDER}","reason":"CUSTOMER","refundMethod":{"originalPaymentMethodsRefund":true},"restock":true,"staffNote":"${TICKET}"}}`,
    );
  });

  it("takes no new id when the Run already has its reply", () => {
    let taken = 0;
    actionsForRun(result({ route: "auto", actions: cancelAndReply }), { ticketId: TICKET, newActionId: () => `${++taken}` });
    expect(taken).toBe(0);
  });
});
