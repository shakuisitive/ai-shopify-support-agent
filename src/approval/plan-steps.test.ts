import { describe, expect, it } from "vitest";
import {
  buildCancelOrder,
  buildRefundOrder,
  buildSendReply,
  buildUpdateShippingAddress,
  serialisePayload,
  type ActionPayload,
} from "../store/actions";
import { planSteps, type PlanAction } from "./plan-steps";
import { snapshotOf } from "./testing/snapshot";

const TICKET = "01900000-0000-7000-8000-0000000000a1";
const CHANGE = "01900000-0000-7000-8000-0000000000c1";
const REPLY = "01900000-0000-7000-8000-0000000000c2";
const ORDER = "gid://shopify/Order/5002";

const asAction = (payload: ActionPayload, seq: number): PlanAction => ({
  id: payload.actionId,
  kind: payload.kind,
  seq,
  payload: serialisePayload(payload),
});

const reply = (seq: number) => asAction(buildSendReply({ actionId: REPLY, ticketId: TICKET, text: "Done, Grace." }), seq);

const refund = (lines: { lineItemId: string; title: string; quantity: number }[], amounts: string[]) =>
  asAction(
    buildRefundOrder({
      actionId: CHANGE,
      ticketId: TICKET,
      orderId: ORDER,
      preview: {
        amount: { amount: amounts.reduce((sum, a) => sum + Number(a), 0).toFixed(2), currencyCode: "USD" },
        refundLineItems: lines,
        transactions: amounts.map((amount, i) => ({
          kind: "SUGGESTED_REFUND" as const,
          gateway: "bogus",
          parentId: `gid://shopify/OrderTransaction/${i + 1}`,
          amount: { amount, currencyCode: "USD" },
        })),
      },
    }),
    1,
  );

const MUG = { lineItemId: "gid://shopify/LineItem/1", title: "Ceramic Mug", quantity: 2 };
const TOWEL = { lineItemId: "gid://shopify/LineItem/2", title: "Tea Towel", quantity: 1 };

describe("planSteps", () => {
  it("gives a refund its items, quantities, total and how the money goes back, then the reply after it", () => {
    const steps = planSteps([reply(2), refund([MUG], ["36.00"])], snapshotOf(), "Grace");

    expect(steps.map(({ number, kind, title, details, address }) => ({ number, kind, title, details, address }))).toEqual([
      {
        number: 1,
        kind: "refund_order",
        title: "Refund Ceramic Mug ×2, $36.00",
        details: ["Back to the original payment method", "No restock"],
        address: null,
      },
      { number: 2, kind: "send_reply", title: "Send the reply below to Grace", details: ["Only if step 1 succeeds"], address: null },
    ]);
  });

  it("adds up a refund over several items and payments", () => {
    const [step] = planSteps([refund([MUG, TOWEL], ["40.00", "8.50"])], snapshotOf(), "Grace");

    expect(step?.title).toBe("Refund Ceramic Mug ×2 and Tea Towel ×1, $48.50");
  });

  it("calls an item the Snapshot doesn't hold an item not on the order", () => {
    const [step] = planSteps([refund([{ lineItemId: "gid://shopify/LineItem/99", title: "x", quantity: 1 }], ["5.00"])], snapshotOf(), "Grace");

    expect(step?.title).toBe("Refund an item not on the order ×1, $5.00");
  });

  it.each([
    [true, "Refund the full order to the original payment method"],
    [false, "No refund"],
  ])("gives a cancel with refund %s its order, refund and restock", (withRefund, refundLine) => {
    const cancel = asAction(buildCancelOrder({ actionId: CHANGE, ticketId: TICKET, orderId: ORDER, refund: withRefund }), 1);

    const [step] = planSteps([cancel], snapshotOf(), "Grace");

    expect(step).toMatchObject({ number: 1, title: "Cancel order #5002", details: [refundLine, "Restock items"] });
  });

  it("shows the full resulting address of a change: new location fields, the recipient kept from the Snapshot", () => {
    const update = asAction(
      buildUpdateShippingAddress({
        actionId: CHANGE,
        ticketId: TICKET,
        orderId: ORDER,
        address: { address1: "8 King Street", address2: null, city: "Toronto", provinceCode: "ON", zip: "M5H 1A1", countryCode: "CA" },
      }),
      1,
    );

    const [step] = planSteps([update], snapshotOf(), "Grace");

    // Apt 4 from the old address is gone: Shopify clears every location field the new address lacks.
    expect(step).toMatchObject({
      title: "Change the shipping address to",
      details: [],
      address: ["Grace Lee", "8 King Street", "Toronto ON M5H 1A1", "Canada"],
    });
  });

  it("uses a recipient name given in the change, and names a country the old address wasn't in", () => {
    const update = asAction(
      buildUpdateShippingAddress({
        actionId: CHANGE,
        ticketId: TICKET,
        orderId: ORDER,
        address: { address1: "1 Main St", address2: "Unit 2", city: "Portland", provinceCode: "OR", zip: "97201", countryCode: "US", firstName: "Sam" },
      }),
      1,
    );

    const [step] = planSteps([update], snapshotOf(), "Grace");

    expect(step?.address).toEqual(["Sam Lee", "1 Main St", "Unit 2", "Portland OR 97201", "United States"]);
  });

  it("gives a reply-only Run one step with no condition", () => {
    expect(planSteps([reply(1)], null, "Grace").map(({ title, details }) => ({ title, details }))).toEqual([
      { title: "Send the reply below to Grace", details: [] },
    ]);
  });

  it("keeps the stored payload as the exact call of a change, its key order untouched, and none for the reply", () => {
    const cancel = asAction(buildCancelOrder({ actionId: CHANGE, ticketId: TICKET, orderId: ORDER, refund: false }), 1);

    const [change, sent] = planSteps([cancel, reply(2)], snapshotOf(), "Grace");

    expect(change?.exactCall).toBe(cancel.payload);
    expect(sent?.exactCall).toBeNull();
  });
});
